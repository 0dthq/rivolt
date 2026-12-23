import SwiftUI
import XCTest
@testable import Rivolt

private final class DeleteStub: URLProtocol {
    nonisolated(unsafe) static var status = 200
    /// What a DELETE gets: a status, or nil for a dropped connection.
    nonisolated(unsafe) static var deleteStatus: Int? = 204
    nonisolated(unsafe) static var seen: [URLRequest] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        Self.seen.append(request)
        var status = Self.status
        if request.httpMethod == "DELETE" {
            guard let s = Self.deleteStatus else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
            status = s
        }
        let resp = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"id":"u","username":"sam"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class HeldToken: TokenStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String? = "tok"
    var held: String? { lock.withLock { value } }
    func token(for server: URL) throws -> String? { held }
    func setToken(_ token: String, for server: URL) throws { lock.withLock { value = token } }
    func deleteToken(for server: URL) throws { lock.withLock { value = nil } }
}

@MainActor
final class DeleteAccountTests: XCTestCase {
    private let proof = StepUpProof(code: "code", verifier: "verifier")

    private func signedIn(_ tokens: HeldToken, defaults given: UserDefaults? = nil) async throws -> AppState {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [DeleteStub.self]
        let defaults = try given ?? XCTUnwrap(UserDefaults(suiteName: "delete-tests-\(UUID().uuidString)"))
        let s = AppState(tokens: tokens, defaults: defaults, session: URLSession(configuration: c))
        DeleteStub.status = 200
        DeleteStub.deleteStatus = 204
        DeleteStub.seen = []
        await s.bootstrap()
        return s
    }

    func testADeletedAccountSignsThisPhoneOutAndSaysSo() async throws {
        let tokens = HeldToken()
        let s = try await signedIn(tokens)
        DeleteStub.seen = []
        try await s.deleteAccount(proof)
        XCTAssertEqual(s.phase, .loggedOut)
        XCTAssertEqual(s.signInNotice, "Your account was deleted.")
        XCTAssertNil(tokens.held)
        XCTAssertEqual(DeleteStub.seen.map(\.httpMethod), ["DELETE"], "one delete, and no sign-out call to a server that has ended the session")
        XCTAssertEqual(DeleteStub.seen.first?.value(forHTTPHeaderField: "X-Rivolt-Step-Up"), "code.verifier")
        s.clearSignInNotice()
        XCTAssertNil(s.signInNotice)
    }

    func testARefusedDeleteChangesNothing() async throws {
        let tokens = HeldToken()
        let s = try await signedIn(tokens)
        DeleteStub.deleteStatus = 403
        do { try await s.deleteAccount(proof); XCTFail("403 should throw") } catch {}
        DeleteStub.status = 401
        await s.recheckAfterDeletion()
        XCTAssertEqual(s.phase, .loggedIn(username: "sam"), "nothing was sent that could have deleted it")
        XCTAssertNil(s.signInNotice)
    }

    /// The connection drops while the server deletes: the app looks, and never sends the delete again.
    func testNoAnswerIsLookedUpAndNeverSentAgain() async throws {
        let tokens = HeldToken()
        let s = try await signedIn(tokens)
        DeleteStub.seen = []
        DeleteStub.deleteStatus = nil
        do { try await s.deleteAccount(proof); XCTFail("no answer should throw") } catch { XCTAssertTrue(DeleteAnswer.mayHaveRun(error)) }
        var found = await s.recheckAfterDeletion()
        XCTAssertEqual(found, .mayBeRunning)
        DeleteStub.status = 503
        found = await s.recheckAfterDeletion()
        XCTAssertEqual(found, .mayBeRunning)
        XCTAssertEqual(s.phase, .loggedIn(username: "sam"))
        DeleteStub.status = 401
        found = await s.recheckAfterDeletion()
        XCTAssertEqual(found, .gone)
        XCTAssertEqual(s.phase, .loggedOut)
        XCTAssertEqual(s.signInNotice, "You're signed out. Your account was probably deleted. If it was, signing in again makes a new, empty account.")
        XCTAssertNil(tokens.held)
        XCTAssertEqual(DeleteStub.seen.filter { $0.httpMethod == "DELETE" }.count, 1)
    }

    func testAnAccountStillThereAfterTheLongestRunWasNotDeleted() async throws {
        let s = try await signedIn(HeldToken())
        DeleteStub.deleteStatus = 504
        do { try await s.deleteAccount(proof); XCTFail("504 should throw") } catch {}
        let found = await s.recheckAfterDeletion(now: Date().addingTimeInterval(DeleteAnswer.longestRun + 5))
        XCTAssertEqual(found, .notDeleted)
        let again = await s.recheckAfterDeletion()
        XCTAssertEqual(again, .notDeleted, "Check again after the app coming to the front has settled it")
        DeleteStub.status = 401
        await s.recheckAfterDeletion()
        XCTAssertEqual(s.phase, .loggedIn(username: "sam"), "settled: a session that ends later is not told as a deletion")
    }

    /// iOS ended the app while it waited: the next launch says it too.
    func testTheNextLaunchSaysIt() async throws {
        let tokens = HeldToken()
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "delete-tests-\(UUID().uuidString)"))
        let s = try await signedIn(tokens, defaults: defaults)
        DeleteStub.deleteStatus = nil
        try? await s.deleteAccount(proof)
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [DeleteStub.self]
        DeleteStub.status = 401
        let next = AppState(tokens: tokens, defaults: defaults, session: URLSession(configuration: c))
        await next.bootstrap()
        XCTAssertEqual(next.phase, .loggedOut)
        XCTAssertEqual(next.signInNotice, AppState.accountProbablyDeleted)
        XCTAssertNil(tokens.held)
    }
}
