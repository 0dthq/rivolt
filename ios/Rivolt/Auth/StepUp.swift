import AuthenticationServices
import Foundation
import Observation
import SwiftUI

/// What the app may do only right after a new sign-in: the server's names for them (`step_up` in GET /api/app/config).
enum StepUpAction: String {
    case export
    case deleteHistory = "delete_history"
    case deleteAccount = "delete_account"
    case replaceRivian = "rivian_replace"
    case disconnectRivian = "rivian_disconnect"
    case receiptsOff = "receipts_off"
    case removePasskey = "passkey_remove"
    case signOutOthers = "signout_others"
}

/// The one-time proof of a fresh sign-in, good for one action. Held only by the call it is for.
struct StepUpProof: Equatable {
    static let header = "X-Rivolt-Step-Up"
    let code: String
    let verifier: String
    var headerValue: String { "\(code).\(verifier)" }
}

/// Signs in again to confirm one action: asks the server for its page, opens it in a browser session that shares no cookies, and returns the
/// proof the action is then sent with. Like `SignInFlow`, nothing is logged or stored.
@MainActor
struct StepUpFlow {
    let server: URL
    let client: APIClient
    let authenticator: WebAuthenticator

    /// `email`: the Rivian account a `replaceRivian` is for.
    func run(_ action: StepUpAction, email: String? = nil) async throws -> StepUpProof {
        let pkce = try PKCE.generate()
        let answer = try await client.stepUp(purpose: action.rawValue, challenge: pkce.challenge, email: email)
        guard let start = Self.startURL(answer, server: server) else { throw SignInError.failed }
        let callback = SignInCallback.forServer(server)
        switch callback.outcome(of: try await authenticator.authenticate(start: start, callback: callback)) {
        case .denied: throw SignInError.cancelled
        case .failed: throw SignInError.failed
        case .code(let code): return StepUpProof(code: code, verifier: pkce.verifier)
        }
    }

    /// The page is a path of the server asked, never another site.
    static func startURL(_ answer: String, server: URL) -> URL? {
        guard answer.hasPrefix("/"), let url = URL(string: answer, relativeTo: server)?.absoluteURL,
              ServerURL.origin(of: url) == ServerURL.origin(of: server) else { return nil }
        return url
    }
}

/// The words these screens share.
enum StepUpWords {
    static let needsNewerServer = "This needs a newer Rivolt server. Until then, use its web app."
    static let unavailable = "This server can't confirm it's you from the phone. Use its web app."
    static let expired = "That confirmation expired or was already used. Nothing was changed. Try again."
    static let noAnswer = "We didn't get an answer. The delete may still be running."
    static let signInFirst = "You sign in once more first, so a borrowed phone isn't enough."
    static let demo = "The demo has no account behind it."

    /// The server's refusal of a write it doesn't take from the app (its app_write_allowlist.go).
    static let notFromTheApp = "this action is not available from the iPhone app"

    /// Why this can't be done on this server, nil when it can.
    static func missing(_ action: StepUpAction, _ config: AppConfig) -> String? {
        if config.stepUp?.contains(action.rawValue) == true { return nil }
        return config.appLogin ? needsNewerServer : unavailable
    }

    static func failure(_ error: Error) -> String {
        switch error {
        case let e as SignInError: return e.errorDescription ?? ""
        case is ExportBroke: return ExportDataView.brokeOff
        case APIError.server(_, "step_up_invalid", _), APIError.server(_, "step_up_required", _): return expired
        case APIError.server(_, "step_up_unavailable", _): return unavailable
        case APIError.server(_, "purpose_not_supported", _), APIError.server(403, notFromTheApp, _), APIError.server(404, _, _): return needsNewerServer
        case APIError.server(409, let m, _) where m.hasPrefix("cannot delete the last admin"):
            return "This is the server's only admin account. Make another account an admin first."
        case APIError.server(429, _, _): return "Too many tries. Wait 10 minutes, then try again."
        default: return UserFacingError.words(error)
        }
    }
}

/// How a delete that was sent ended, when it did not say it was done.
enum DeleteAnswer {
    /// The server gives a delete this long, also after the connection is lost. Past it, whatever is still there was not deleted.
    static let longestRun: TimeInterval = 5 * 60 + 30

    /// True when the delete may have run, or may still be running: no answer, a gateway's error in place of one, or a server error part way.
    static func mayHaveRun(_ error: Error) -> Bool {
        switch error {
        case let e as URLError:
            switch e.code {
            // Never reached the server.
            case .notConnectedToInternet, .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .dataNotAllowed, .internationalRoamingOff,
                 .secureConnectionFailed, .serverCertificateUntrusted: return false
            default: return true
            }
        case is CancellationError: return true
        case APIError.server(let status, _, _): return (500...599).contains(status)
        case APIError.decoding: return true // a 2xx the app could not read
        default: return false
        }
    }
}

/// One confirmed action on a screen: told what is wrong first, then the sign-in, then the action, once. Nothing here repeats by itself.
@MainActor
@Observable
final class ConfirmedAction<Value> {
    enum Phase {
        case ready
        case confirming
        case working
        case done(Value)
        case failed(String)
        /// A delete was sent and may be running (see `DeleteAnswer`).
        case noAnswer(sent: Date)
    }

    private(set) var phase = Phase.ready

    var busy: Bool {
        switch phase {
        case .confirming, .working: return true
        default: return false
        }
    }

    var problem: String? { if case .failed(let why) = phase { return why } else { return nil } }

    func reset() { if !busy { phase = .ready } }
    func finish(_ value: Value) { phase = .done(value) }
    func fail(_ why: String) { phase = .failed(why) }

    /// `check` sends the action with no proof: the server looks at the request, says what is wrong with it, or that it needs a sign-in, and
    /// does nothing. `deletes`: a lost answer is told as one.
    func run(_ action: StepUpAction, flow: StepUpFlow, deletes: Bool, check: (() async throws -> Void)? = nil,
             act: (StepUpProof) async throws -> Value) async {
        guard !busy else { return }
        phase = .confirming
        let proof: StepUpProof
        do {
            if let why = StepUpWords.missing(action, try await flow.client.appConfig()) { phase = .failed(why); return }
            if let check {
                do { try await check() } catch APIError.server(403, "step_up_required", _) {}
            }
            proof = try await flow.run(action)
        } catch SignInError.cancelled {
            phase = .ready
            return
        } catch {
            phase = .failed(StepUpWords.failure(error))
            return
        }
        phase = .working
        let sent = Date()
        do {
            phase = .done(try await act(proof))
        } catch {
            phase = deletes && DeleteAnswer.mayHaveRun(error) ? .noAnswer(sent: sent) : .failed(StepUpWords.failure(error))
        }
    }
}

extension AppState {
    func stepUpFlow(_ session: WebAuthenticationSession) -> StepUpFlow {
        #if DEBUG
        if UITestLaunch.directories != nil { return StepUpFlow(server: serverURL, client: client, authenticator: FixtureAuthenticator()) }
        #endif
        return StepUpFlow(server: serverURL, client: client, authenticator: SystemWebAuthenticator(session: session, browser: .ephemeral))
    }
}
