import XCTest
@testable import Rivolt

private final class PasskeyStub: URLProtocol {
    /// Last path component -> the answer; nil: a dropped connection.
    nonisolated(unsafe) static var answers: [String: (Int, String)?] = [:]
    nonisolated(unsafe) static var seen: [String] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        let what = request.url!.lastPathComponent
        Self.seen.append(what)
        guard let (status, body) = Self.answers[what] ?? (404, "{}") else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private struct PasskeyToken: TokenStore {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
private final class FakePhone: PasskeyCreator {
    var made: [PasskeyCreation.PublicKey] = []
    var failure: PasskeyError?
    func site(for server: URL) -> String? { SystemPasskeyCreator.site(for: server) }
    func create(_ key: PasskeyCreation.PublicKey) async throws -> JSONValue {
        made.append(key)
        if let failure { throw failure }
        return .object([:])
    }
}

@MainActor
final class PasskeyAddingTests: XCTestCase {
    private let server = URL(string: "https://rivolt.dev")!
    private let phone = FakePhone()
    private let adding = PasskeyAdding()

    private func begun(site: String = "rivolt.dev") -> String {
        #"{"ceremony_id":"c1","options":{"publicKey":{"challenge":"-_8","rp":{"id":"\#(site)","name":"Rivolt"},"user":{"id":"AQID","name":"driver@example.com","displayName":"D"},"excludeCredentials":[{"type":"public-key","id":"AQID"}]}}}"#
    }

    override func setUp() async throws {
        PasskeyStub.seen = []
        PasskeyStub.answers = ["config": (200, #"{"server":"rivolt","api_version":1,"app_login":true,"step_up":["passkey_remove"]}"#), "begin": (200, begun()),
                               "finish": (200, #"{"passkey":{"id":"k","label":"Example iPhone"}}"#)]
    }

    private func add(to url: URL? = nil) async {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [PasskeyStub.self]
        let at = url ?? server
        await adding.add(password: "example", label: "Example iPhone", server: at,
                         client: APIClient(baseURL: at, tokens: PasskeyToken(), session: URLSession(configuration: c)), creator: phone)
    }

    func testAPasskeyIsAdded() async {
        await add()
        XCTAssertEqual(adding.phase, .added("Example iPhone"))
        XCTAssertEqual(PasskeyStub.seen, ["config", "begin", "finish"])
        XCTAssertEqual(phone.made.first?.excludeCredentials?.map(\.id), ["AQID"])
    }

    func testThePasswordIsNotSentWhereNoPasskeyCouldBeMade() async {
        await add(to: URL(string: "https://rivolt.example")!)
        XCTAssertEqual(adding.phase, .failed(PasskeyAdding.onlyRivolt))
        XCTAssertEqual(PasskeyStub.seen, [])
        PasskeyStub.answers["config"] = (200, #"{"server":"rivolt","api_version":1,"app_login":true}"#)
        adding.reset()
        await add()
        XCTAssertEqual(adding.phase, .failed(StepUpWords.needsNewerServer))
        XCTAssertEqual(PasskeyStub.seen, ["config"], "an older server is not sent the password")
    }

    func testAKeyIsNeverMadeForAnotherSite() async {
        PasskeyStub.answers["begin"] = (200, begun(site: "example.com"))
        await add()
        XCTAssertEqual(adding.phase, .failed(PasskeyAdding.onlyRivolt))
        XCTAssertTrue(phone.made.isEmpty)
    }

    func testEachRefusalIsSaidInPlainWords() async {
        for (status, code, words) in [(403, "password_incorrect", "That password isn't right."),
                                      (429, "too many attempts, try again later", "Too many tries. Wait 15 minutes, then try again."),
                                      (409, "too_many_passkeys", "Your account has as many passkeys as it can. Remove one first."),
                                      (409, "passkeys_need_an_email_account", "A passkey needs an account with an email and password.")] {
            PasskeyStub.answers["begin"] = (status, #"{"error":"\#(code)"}"#)
            await add()
            XCTAssertEqual(adding.phase, .failed(words))
        }
        XCTAssertTrue(phone.made.isEmpty)
    }

    func testCancellingOnThePhoneSaysNothingAndAKeyAlreadyHereIsSaid() async {
        phone.failure = .cancelled
        await add()
        XCTAssertEqual(adding.phase, .ready)
        phone.failure = .alreadyHere
        await add()
        XCTAssertEqual(adding.phase, .failed("This phone already has a passkey for your account."))
        XCTAssertFalse(PasskeyStub.seen.contains("finish"))
    }

    func testAKeyTheServerMayNotHaveIsTold() async {
        PasskeyStub.answers["finish"] = (400, #"{"error":"registration_failed"}"#)
        await add()
        XCTAssertEqual(adding.phase, .failed("Rivolt didn't accept the new passkey. Delete it in the Passwords app, then try again."))
        PasskeyStub.answers["finish"] = .some(nil)
        await add()
        guard case .failed(let words) = adding.phase else { return XCTFail("\(adding.phase)") }
        XCTAssertTrue(words.hasPrefix("We didn't get an answer."), words)
    }

    func testOnlyRivoltsOwnServerHasASite() {
        XCTAssertEqual(SystemPasskeyCreator.site(for: server), "rivolt.dev")
        XCTAssertNil(SystemPasskeyCreator.site(for: URL(string: "https://preview.rivolt.dev")!))
        XCTAssertNil(SystemPasskeyCreator.site(for: URL(string: "https://rivolt.dev.example")!))
    }

    func testBase64ForURLsBothWays() {
        for n in 0..<9 {
            let d = Data((0..<n).map { UInt8(255 - $0 * 7) })
            XCTAssertEqual(Base64URL.decode(Base64URL.encode(d)), d)
        }
        XCTAssertEqual(Base64URL.encode(Data([251, 255])), "-_8")
        XCTAssertNil(Base64URL.decode("not base64!"))
    }
}
