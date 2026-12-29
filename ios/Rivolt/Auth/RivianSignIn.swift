import Foundation
import Observation

/// What the server says after each step of a Rivian sign-in: a code is wanted, or the account is connected.
struct RivianSignInAnswer: Decodable, Equatable {
    var authenticated: Bool?
    var mfaPending: Bool?
    var email: String?
    /// How many vehicles the account lists; -1 when that is not known yet, nil when another device finished this sign-in.
    var vehicleCount: Int?
}

/// Signing in to Rivian: email and password, then Rivian's one-time code when it asks for one. The password goes to the Rivolt server for this one
/// sign-in. It is held here only while that request, or the confirmation the server wants before another Rivian account is connected, is under way.
@MainActor
@Observable
final class RivianSignInModel {
    enum Step: Equatable {
        case account
        case code(email: String)
        case done(email: String, vehicles: Int?)
    }

    enum Working: Equatable { case signingIn, confirming, checkingCode }

    private(set) var step = Step.account
    private(set) var working: Working?
    private(set) var problem: String?
    /// Not a problem: what to do next.
    private(set) var note: String?

    private var password: String?
    /// A confirmation whose password was dropped meanwhile. It is good for this email only, once.
    private var kept: (email: String, proof: StepUpProof)?

    var isConnected: Bool { if case .done = step { return true } else { return false } }

    /// The app went to the background: nothing that is still held may stay.
    func forgetPassword() { password = nil }

    func startOver() {
        guard working == nil else { return }
        step = .account
        problem = nil
        note = nil
    }

    func signIn(email typed: String, password typedPassword: String, flow: StepUpFlow) async {
        guard working == nil else { return }
        let email = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !email.isEmpty, !typedPassword.isEmpty else { return }
        password = typedPassword
        working = .signingIn
        problem = nil
        note = nil
        defer { password = nil; working = nil }
        let proof = kept.flatMap { Self.same($0.email, email) ? $0.proof : nil }
        kept = nil
        do {
            do {
                try await send(email, typedPassword, proof, flow.client)
            } catch APIError.server(403, "step_up_required", _) {
                if let why = StepUpWords.missing(.replaceRivian, try await flow.client.appConfig()) { problem = why; return }
                working = .confirming
                let fresh = try await flow.run(.replaceRivian, email: email)
                guard let held = password else {
                    kept = (email, fresh)
                    note = RivianSignInWords.passwordAgain
                    return
                }
                working = .signingIn
                try await send(email, held, fresh, flow.client)
            }
        } catch SignInError.cancelled {
            note = nil
        } catch {
            problem = RivianSignInWords.password(error)
        }
    }

    func sendCode(_ typed: String, client: APIClient) async {
        let otp = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard working == nil, case .code(let email) = step, !otp.isEmpty else { return }
        working = .checkingCode
        problem = nil
        defer { working = nil }
        do {
            finish(try await client.rivianCode(otp), email: email)
        } catch {
            problem = RivianSignInWords.code(error)
            if RivianSignInWords.endsTheSignIn(error) { step = .account }
        }
    }

    private func send(_ email: String, _ password: String, _ proof: StepUpProof?, _ client: APIClient) async throws {
        finish(try await client.rivianLogin(email: email, password: password, proof: proof), email: email)
    }

    private func finish(_ a: RivianSignInAnswer, email: String) {
        if a.authenticated == true {
            step = .done(email: a.email ?? email, vehicles: a.vehicleCount.flatMap { $0 < 0 ? nil : $0 })
        } else if a.mfaPending == true {
            step = .code(email: email)
        } else {
            problem = UserFacingError.words(APIError.server(status: 500, message: ""))
        }
    }

    /// The server's rule for one Rivian account: spaces around the email and its case don't count.
    static func same(_ a: String, _ b: String) -> Bool { a.lowercased() == b.lowercased() }
}

/// The words of the Rivian sign-in.
enum RivianSignInWords {
    static let title = "Rivian account"
    static let intro = "Use the email and password of your Rivian app. Rivolt uses the password once, to sign in to Rivian, and doesn't store it. Rivolt reads your truck's data and sends nothing to your truck unless you ask."
    static let passwordAgain = "It's confirmed. Enter your Rivian password again to finish."
    static let codeIntro = "Rivian sent a code to your phone or email. Enter it here."
    static let otherAccount = "If this isn't the Rivian account you connected before, you confirm it's you first."
    static let disconnectQuestion = "Disconnect Rivian?"
    static let disconnectWarning = "Rivolt deletes the stored Rivian sign-in and stops recording until you connect again. Your history stays."
    static let disconnected = "Rivian is disconnected. Nothing new is recorded until you connect again. Your history is still here."
    static let wrongPassword = "Rivian didn't accept that email or password. Check both and try again. It's the sign-in you use in the Rivian app."
    static let wrongCode = "Rivian didn't accept that code. Check it and try again, or start again to get a new one."
    static let startAgain = "That code can't be used any more. Sign in again to get a new one."
    static let tooMany = "Too many tries. Wait 15 minutes, then try again."
    static let notSaved = "The sign-in wasn't saved. Try again."

    /// What went wrong with the email and password.
    static func password(_ error: Error) -> String {
        switch error {
        case APIError.rivianReauth: return wrongPassword
        case APIError.server(409, _, _): return "Another sign-in to Rivian was under way. Try again."
        default: return shared(error)
        }
    }

    /// What went wrong with the code.
    static func code(_ error: Error) -> String {
        switch error {
        case APIError.rivianReauth, APIError.server(502, _, _): return wrongCode
        case APIError.server(409, _, _), APIError.server(403, "step_up_required", _): return startAgain
        default: return shared(error)
        }
    }

    /// Nothing can take a code any more: back to the email and password.
    static func endsTheSignIn(_ error: Error) -> Bool {
        switch error {
        case APIError.server(409, _, _), APIError.server(403, "step_up_required", _): return true
        case APIError.server(500, _, _): return true // the code may be used up: Rivian took it and the sign-in could not be saved
        default: return false
        }
    }

    private static func shared(_ error: Error) -> String {
        switch error {
        case APIError.server(429, _, _): return tooMany
        case APIError.server(402, "pro_required", _): return ProCopy.connectNeedsPro
        case APIError.server(500, _, _): return notSaved
        case let e as URLError where e.code == .timedOut || e.code == .networkConnectionLost:
            return "We didn't get an answer. Try again: signing in twice does no harm."
        default: return StepUpWords.failure(error)
        }
    }

    /// The line under "Connected".
    static func found(_ vehicles: Int?) -> String {
        switch vehicles {
        case nil: return "Rivolt is looking for your vehicles. They show up in a few minutes."
        case 0?: return "This Rivian account lists no vehicle. If you're an authorized driver, accept the invite in the Rivian app first."
        case 1?: return "1 vehicle found."
        case let n?: return "\(n) vehicles found."
        }
    }

    /// Whether there is a Rivian sign-in to forget. One that stopped working is still stored and still says `authenticated`; `needsReauth` alone
    /// says nothing, since an older server keeps it after a disconnect.
    static func canDisconnect(_ s: RivianStatus?) -> Bool { s?.authenticated == true }

    /// Where the connection stands, above the sign-in.
    static func status(_ s: RivianStatus?) -> String? {
        guard let s, s.enabled != false else { return nil }
        if s.needsReauth == true { return RivianExpiryLogic.signInAgain }
        guard s.authenticated == true else { return nil }
        if let expiring = RivianExpiryLogic.notice(s) { return expiring }
        return "Your Rivian is connected. You only need this to sign in again or to use another Rivian account."
    }
}
