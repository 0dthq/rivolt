import AuthenticationServices
import Foundation
import Observation
import SwiftUI

/// What the server asks the phone to make (`options.publicKey` of register/begin), as much of it as the phone uses.
struct PasskeyCreation: Decodable, Equatable {
    struct Options: Decodable, Equatable {
        let publicKey: PublicKey
    }
    struct PublicKey: Decodable, Equatable {
        struct Party: Decodable, Equatable { let id: String }
        struct User: Decodable, Equatable { let id: String; let name: String }
        struct Known: Decodable, Equatable { let id: String }
        let challenge: String
        let rp: Party
        let user: User
        let excludeCredentials: [Known]?
    }
    let ceremonyId: String
    let options: Options
}

/// Makes a passkey on this phone. The system asks for Face ID, Touch ID or the passcode; the app never holds the private key.
@MainActor
protocol PasskeyCreator {
    /// The site this app can make passkeys for on `server`, nil when there is none: iOS allows only a domain the app is associated with.
    func site(for server: URL) -> String?
    func create(_ key: PasskeyCreation.PublicKey) async throws -> JSONValue
}

enum PasskeyError: Error { case cancelled, alreadyHere, failed }

struct SystemPasskeyCreator: PasskeyCreator {
    let controller: AuthorizationController

    func site(for server: URL) -> String? { Self.site(for: server) }

    nonisolated static func site(for server: URL) -> String? {
        guard case .https(let host, _) = SignInCallback.forServer(server) else { return nil }
        return host
    }

    func create(_ key: PasskeyCreation.PublicKey) async throws -> JSONValue {
        guard let challenge = Base64URL.decode(key.challenge), let user = Base64URL.decode(key.user.id) else { throw PasskeyError.failed }
        let request = ASAuthorizationPlatformPublicKeyCredentialProvider(relyingPartyIdentifier: key.rp.id)
            .createCredentialRegistrationRequest(challenge: challenge, name: key.user.name, userID: user)
        request.userVerificationPreference = .required
        request.excludedCredentials = (key.excludeCredentials ?? []).compactMap { Base64URL.decode($0.id) }
            .map { ASAuthorizationPlatformPublicKeyCredentialDescriptor(credentialID: $0) }
        do {
            guard case .passkeyRegistration(let made) = try await controller.performRequest(request), let attestation = made.rawAttestationObject else { throw PasskeyError.failed }
            return Self.credential(id: made.credentialID, clientData: made.rawClientDataJSON, attestation: attestation)
        } catch let e as ASAuthorizationError {
            switch e.code {
            case .canceled: throw PasskeyError.cancelled
            case .matchedExcludedCredential: throw PasskeyError.alreadyHere
            default: throw PasskeyError.failed
            }
        }
    }

    /// The answer as a browser sends it (PublicKeyCredential.toJSON).
    nonisolated static func credential(id: Data, clientData: Data, attestation: Data) -> JSONValue {
        .object(["id": .string(Base64URL.encode(id)), "rawId": .string(Base64URL.encode(id)), "type": .string("public-key"),
                 "authenticatorAttachment": .string("platform"), "clientExtensionResults": .object([:]),
                 "response": .object(["clientDataJSON": .string(Base64URL.encode(clientData)), "attestationObject": .string(Base64URL.encode(attestation)),
                                      "transports": .array([.string("internal"), .string("hybrid")])])])
    }
}

/// Base64 for URLs, without padding.
enum Base64URL {
    static func encode(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func decode(_ s: String) -> Data? {
        let plain = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/").replacingOccurrences(of: "=", with: "")
        return Data(base64Encoded: plain + String(repeating: "=", count: (4 - plain.count % 4) % 4))
    }
}

/// Adds a passkey: the account password first, then the phone makes the key, then the server takes it. The password is sent once and not kept.
@MainActor
@Observable
final class PasskeyAdding {
    enum Phase: Equatable { case ready, checking, making, added(String), failed(String) }

    private(set) var phase = Phase.ready
    var busy: Bool { phase == .checking || phase == .making }

    static let onlyRivolt = "This app can add a passkey only for rivolt.dev. For this server, add one in its web app."

    func reset() { if !busy { phase = .ready } }

    func add(password: String, label: String, server: URL, client: APIClient, creator: PasskeyCreator) async {
        guard !busy, !password.isEmpty else { return }
        guard let site = creator.site(for: server) else { phase = .failed(Self.onlyRivolt); return }
        phase = .checking
        let made: JSONValue, ceremony: String
        do {
            // An older server would refuse: don't send it the password.
            if let why = StepUpWords.missing(.removePasskey, try await client.appConfig()) { phase = .failed(why); return }
            let begun = try await client.beginPasskey(password: password)
            // Never make a key for another site than this server's own.
            guard begun.options.publicKey.rp.id == site else { phase = .failed(Self.onlyRivolt); return }
            phase = .making
            ceremony = begun.ceremonyId
            made = try await creator.create(begun.options.publicKey)
        } catch PasskeyError.cancelled {
            phase = .ready
            return
        } catch {
            phase = .failed(Self.words(error))
            return
        }
        do {
            phase = .added(try await client.finishPasskey(ceremony: ceremony, label: label, credential: made).label)
        } catch {
            phase = .failed(Self.notTaken(error))
        }
    }

    static func words(_ error: Error) -> String {
        switch error {
        case PasskeyError.alreadyHere: return "This phone already has a passkey for your account."
        case is PasskeyError: return "The phone couldn't make a passkey. Check that iCloud Keychain or a passcode is on, then try again."
        case APIError.server(_, "password_incorrect", _): return "That password isn't right."
        case APIError.server(_, "passkeys_need_an_email_account", _): return "A passkey needs an account with an email and password."
        case APIError.server(_, "too_many_passkeys", _): return "Your account has as many passkeys as it can. Remove one first."
        case APIError.server(429, _, _): return "Too many tries. Wait 15 minutes, then try again."
        case APIError.server(_, "not_available_from_the_app", _), APIError.server(403, StepUpWords.notFromTheApp, _): return StepUpWords.needsNewerServer
        default: return UserFacingError.words(error)
        }
    }

    /// The phone has made its key by now, and the server may not know it.
    static func notTaken(_ error: Error) -> String {
        if case APIError.server(400..<500, _, _) = error {
            return "Rivolt didn't accept the new passkey. Delete it in the Passwords app, then try again."
        }
        return "We didn't get an answer. If the new passkey isn't in the list, delete it in the Passwords app and try again."
    }
}
