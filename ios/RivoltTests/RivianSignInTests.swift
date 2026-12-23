import XCTest
@testable import Rivolt

private let proofCode = "Q2hhcmdlZC10by04MC1wZXJjZW50LWF0LWhvbWUtb2s"

private final class RivianStub: URLProtocol {
    /// "METHOD last/two" (" proven" with a proof) -> the answers in turn; the last one stays. nil: a dropped connection.
    nonisolated(unsafe) static var answers: [String: [(Int, String)?]] = [:]
    nonisolated(unsafe) static var seen: [(what: String, proof: String?, body: [String: String])] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        let proof = request.value(forHTTPHeaderField: "X-Rivolt-Step-Up")
        let what = "\(request.httpMethod ?? "") " + request.url!.pathComponents.suffix(2).joined(separator: "/") + (proof == nil ? "" : " proven")
        var sent = Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buf = [UInt8](repeating: 0, count: 4096)
            while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; sent.append(buf, count: n) }
        }
        Self.seen.append((what, proof, (try? JSONSerialization.jsonObject(with: sent)) as? [String: String] ?? [:]))
        var line = Self.answers[what] ?? [(404, "{}")]
        let answer = line[0]
        if line.count > 1 { line.removeFirst(); Self.answers[what] = line }
        guard let (status, body) = answer else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private struct RivianToken: TokenStore {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
private final class RivianBrowser: WebAuthenticator {
    var opened = 0
    var answer: Result<String, Error> = .success("https://rivolt.dev/app/callback?code=\(proofCode)")
    var meanwhile: () -> Void = {}
    func authenticate(start: URL, callback: SignInCallback) async throws -> URL {
        opened += 1
        meanwhile()
        return URL(string: try answer.get())!
    }
}

@MainActor
final class RivianSignInTests: XCTestCase {
    private let browser = RivianBrowser()
    private let model = RivianSignInModel()
    private var client: APIClient!
    private let login = "POST rivian/login", proven = "POST rivian/login proven", mfa = "POST rivian/mfa"
    private let needsProof = (403, #"{"error":"step_up_required"}"#)
    private let wantsCode = (200, #"{"authenticated":false,"mfa_pending":true}"#)
    private let refused = (401, #"{"error":"raw text","class":"user_action"}"#)

    override func setUp() async throws {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [RivianStub.self]
        client = APIClient(baseURL: URL(string: "https://rivolt.dev")!, tokens: RivianToken(), session: URLSession(configuration: c))
        RivianStub.seen = []
        RivianStub.answers = [
            "GET app/config": [(200, #"{"server":"rivolt","api_version":1,"app_login":true,"step_up":["rivian_replace"]}"#)],
            "POST app/stepup": [(200, #"{"start_url":"/confirm?start=x"}"#)],
        ]
    }

    private func signIn(_ email: String = "a@x.test", _ password: String = "pw") async {
        await model.signIn(email: email, password: password, flow: StepUpFlow(server: URL(string: "https://rivolt.dev")!, client: client, authenticator: browser))
    }

    func testThePasswordThenTheCode() async {
        RivianStub.answers[login] = [wantsCode]
        RivianStub.answers[mfa] = [refused, (200, #"{"authenticated":true,"email":"a@x.test","vehicle_count":2}"#)]
        await signIn(" a@x.test ")
        XCTAssertEqual(model.step, .code(email: "a@x.test"))
        XCTAssertEqual(RivianStub.seen.last?.body, ["email": "a@x.test", "password": "pw"])
        await model.sendCode("111111", client: client)
        XCTAssertEqual(model.problem, RivianSignInWords.wrongCode)
        XCTAssertEqual(model.step, .code(email: "a@x.test"), "the code can be typed again")
        await model.sendCode(" 123456 ", client: client)
        XCTAssertEqual(RivianStub.seen.last?.body, ["otp": "123456"])
        XCTAssertEqual(model.step, .done(email: "a@x.test", vehicles: 2))
        XCTAssertNil(model.problem)
        XCTAssertEqual(browser.opened, 0, "the account connected before needs no confirmation")
    }

    func testAWrongPasswordIsRiviansAndNotThisPhonesSignIn() async {
        RivianStub.answers[login] = [refused]
        await signIn()
        XCTAssertEqual(model.problem, RivianSignInWords.wrongPassword)
        XCTAssertEqual(model.step, .account)
    }

    func testAnotherAccountIsConfirmedThenSentWithTheProof() async {
        RivianStub.answers[login] = [needsProof]
        RivianStub.answers[proven] = [(200, #"{"authenticated":true,"email":"b@x.test","vehicle_count":-1}"#)]
        await signIn("b@x.test")
        XCTAssertEqual(RivianStub.seen.map(\.what), [login, "GET app/config", "POST app/stepup", proven])
        XCTAssertEqual(RivianStub.seen[2].body["email"], "b@x.test")
        XCTAssertEqual(RivianStub.seen[2].body["purpose"], "rivian_replace")
        XCTAssertNil(RivianStub.seen[2].body["password"])
        XCTAssertTrue(RivianStub.seen[3].proof?.hasPrefix(proofCode + ".") == true)
        XCTAssertEqual(model.step, .done(email: "b@x.test", vehicles: nil), "-1: not known yet")
    }

    func testTheBackgroundDropsThePasswordAndKeepsTheConfirmation() async {
        RivianStub.answers[login] = [needsProof]
        RivianStub.answers[proven] = [wantsCode]
        browser.meanwhile = { [model] in model.forgetPassword() }
        await signIn("b@x.test")
        XCTAssertEqual(model.note, RivianSignInWords.passwordAgain)
        XCTAssertFalse(RivianStub.seen.contains { $0.what == proven })
        await signIn("B@x.test")
        XCTAssertEqual(browser.opened, 1, "confirmed once")
        XCTAssertEqual(RivianStub.seen.last?.what, proven)
        XCTAssertEqual(model.step, .code(email: "B@x.test"))
    }

    func testAConfirmationIsForItsEmailOnly() async {
        RivianStub.answers[login] = [needsProof]
        browser.meanwhile = { [model] in model.forgetPassword() }
        await signIn("b@x.test")
        await signIn("c@x.test")
        XCTAssertEqual(browser.opened, 2)
        XCTAssertFalse(RivianStub.seen.contains { $0.what == proven })
    }

    func testACancelIsQuietAndAnOldServerSaysSo() async {
        RivianStub.answers[login] = [needsProof]
        browser.answer = .failure(SignInError.cancelled)
        await signIn("b@x.test")
        XCTAssertNil(model.problem)
        XCTAssertNil(model.working)
        RivianStub.answers["GET app/config"] = [(200, #"{"server":"rivolt","api_version":1,"app_login":true}"#)]
        await signIn("b@x.test")
        XCTAssertEqual(model.problem, StepUpWords.needsNewerServer)
        RivianStub.answers[login] = [(403, #"{"error":"this action is not available from the iPhone app"}"#)]
        await signIn()
        XCTAssertEqual(model.problem, StepUpWords.needsNewerServer, "a server from before the app could do this")
    }

    func testACodeNothingCanTakeLeadsBackToThePassword() async {
        for answer in [(409, #"{"error":"x","class":"start_again"}"#), needsProof] {
            RivianStub.answers[login] = [wantsCode]
            RivianStub.answers[mfa] = [answer]
            await signIn()
            await model.sendCode("123456", client: client)
            XCTAssertEqual(model.step, .account)
            XCTAssertEqual(model.problem, RivianSignInWords.startAgain)
        }
        RivianStub.answers[login] = [wantsCode]
        RivianStub.answers[mfa] = [(500, #"{"error":"x","class":"not_saved"}"#)]
        await signIn()
        await model.sendCode("123456", client: client)
        XCTAssertEqual(model.step, .account, "Rivian has used the code")
        XCTAssertEqual(model.problem, RivianSignInWords.notSaved)
    }

    func testTheOtherAnswers() async {
        for (answer, words) in [((429, "{}"), RivianSignInWords.tooMany), ((500, "{}"), RivianSignInWords.notSaved),
                                ((402, #"{"error":"pro_required","reason":"paused"}"#), ProCopy.connectNeedsPro),
                                ((200, "{}"), "The server had a problem. Try again in a moment.")] {
            RivianStub.answers[login] = [answer]
            await signIn()
            XCTAssertEqual(model.problem, words)
        }
        RivianStub.answers[login] = [nil]
        await signIn()
        XCTAssertEqual(model.problem, "We didn't get an answer. Try again: signing in twice does no harm.")
        let sent = RivianStub.seen.count
        await signIn("  ", "pw")
        await signIn("a@x.test", "")
        XCTAssertEqual(RivianStub.seen.count, sent, "nothing to send")
    }

    func testTheWords() throws {
        XCTAssertEqual(RivianSignInWords.found(1), "1 vehicle found.")
        XCTAssertEqual(RivianSignInWords.found(3), "3 vehicles found.")
        XCTAssertTrue(RivianSignInWords.found(0).contains("authorized driver"))
        XCTAssertNil(RivianSignInWords.status(nil))
        XCTAssertNil(RivianSignInWords.status(RivianStatus(enabled: true, authenticated: false)))
        XCTAssertEqual(RivianSignInWords.status(RivianStatus(enabled: true, authenticated: true, needsReauth: true)), RivianExpiryLogic.signInAgain)
        XCTAssertTrue(RivianSignInWords.status(RivianStatus(enabled: true, authenticated: true))?.hasPrefix("Your Rivian is connected.") == true)
        XCTAssertEqual(try JSON.decoder().decode(RivianVehicleCount.self, from: Data(#"{"vehicle_count":2}"#.utf8)).vehicleCount, 2)
    }
}
