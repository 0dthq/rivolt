import XCTest
@testable import Rivolt

private let code = "Q2hhcmdlZC10by04MC1wZXJjZW50LWF0LWhvbWUtb2s"

private final class StepUpStub: URLProtocol {
    /// "METHOD last/two" -> status and body, or nil for a dropped connection.
    nonisolated(unsafe) static var answers: [String: (Int, String)?] = [:]
    nonisolated(unsafe) static var seen: [(what: String, proof: String?, timeout: TimeInterval)] = []
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let what = "\(request.httpMethod ?? "") " + request.url!.pathComponents.suffix(2).joined(separator: "/")
        let proof = request.value(forHTTPHeaderField: "X-Rivolt-Step-Up")
        Self.seen.append((what, proof, request.timeoutInterval))
        let answer: (Int, String)?
        if let own = Self.answers[what + (proof == nil ? "" : " proven")] { answer = own } else { answer = (404, "{}") }
        guard let (status, body) = answer else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private struct StepUpToken: TokenStore {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
private final class StepUpBrowser: WebAuthenticator {
    var opened: [URL] = []
    var answer: Result<String, Error> = .success("https://rivolt.dev/app/callback?code=\(code)")
    func authenticate(start: URL, callback: SignInCallback) async throws -> URL {
        opened.append(start)
        return URL(string: try answer.get())!
    }
}

@MainActor
final class StepUpTests: XCTestCase {
    private let server = URL(string: "https://rivolt.dev")!
    private let browser = StepUpBrowser()
    private let model = ConfirmedAction<DeletedHistory>()
    private var client: APIClient!

    override func setUp() async throws {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StepUpStub.self]
        client = APIClient(baseURL: server, tokens: StepUpToken(), session: URLSession(configuration: c))
        StepUpStub.seen = []
        StepUpStub.answers = [
            "GET app/config": (200, #"{"server":"rivolt","api_version":1,"app_login":true,"step_up":["export","delete_history","delete_account"]}"#),
            "POST app/stepup": (200, #"{"start_url":"/confirm?start=x"}"#),
            "POST data/delete-range": (403, #"{"error":"step_up_required"}"#),
            "POST data/delete-range proven": (200, #"{"drives":2,"charges":1,"samples":1400}"#),
        ]
    }

    private func delete() async {
        let client = client!
        await model.run(.deleteHistory, flow: StepUpFlow(server: server, client: client, authenticator: browser), deletes: true,
                        check: { _ = try await client.deleteHistory(before: "2026-07", proof: nil) },
                        act: { try await client.deleteHistory(before: "2026-07", proof: $0) })
    }

    func testTheRequestIsLookedAtThenConfirmedThenSentOnce() async throws {
        await delete()
        guard case .done(let d) = model.phase else { return XCTFail("\(model.phase)") }
        XCTAssertEqual(DeleteHistory.summary(d), "Deleted 2 drives, 1 charge and 1,400 telemetry samples.")
        XCTAssertEqual(StepUpStub.seen.map(\.what), ["GET app/config", "POST data/delete-range", "POST app/stepup", "POST data/delete-range"])
        XCTAssertEqual(browser.opened.map(\.absoluteString), ["https://rivolt.dev/confirm?start=x"])
        let proof = try XCTUnwrap(StepUpStub.seen.last?.proof).split(separator: ".")
        XCTAssertEqual(proof.first.map(String.init), code)
        XCTAssertEqual(proof.last?.count, 43, "the verifier of this sign-in")
        XCTAssertEqual(StepUpStub.seen.last?.timeout, APIClient.slowRequestTimeout, "the server gives a delete five minutes")
        XCTAssertEqual(StepUpStub.seen.filter { $0.proof != nil }.count, 1)
    }

    func testWhatIsWrongIsToldBeforeTheSignIn() async {
        StepUpStub.answers["POST data/delete-range"] = (409, #"{"error":"cannot delete the last admin — promote another user first"}"#)
        await delete()
        XCTAssertEqual(model.problem, "This is the server's only admin account. Make another account an admin first.")
        XCTAssertTrue(browser.opened.isEmpty)
    }

    func testACancelIsQuiet() async {
        for answer in [Result<String, Error>.failure(SignInError.cancelled), .success("https://rivolt.dev/app/callback?error=access_denied")] {
            browser.answer = answer
            await delete()
            guard case .ready = model.phase else { return XCTFail("\(model.phase)") }
        }
        XCTAssertTrue(StepUpStub.seen.allSatisfy { $0.proof == nil })
    }

    func testAnAnswerThatIsNotThisServersIsRefused() async {
        browser.answer = .success("https://evil.test/app/callback?code=\(code)")
        await delete()
        XCTAssertEqual(model.problem, SignInError.failed.errorDescription)
        for bad in ["https://evil.test/x", "//evil.test/x", "x", ""] { XCTAssertNil(StepUpFlow.startURL(bad, server: server), bad) }
    }

    func testNoAnswerIsNotSentAgain() async {
        for lost in [(Int, String)?.none, (504, ""), (500, "{}")] {
            model.reset()
            StepUpStub.seen = []
            StepUpStub.answers.updateValue(lost, forKey: "POST data/delete-range proven")
            await delete()
            guard case .noAnswer = model.phase else { return XCTFail("\(model.phase)") }
            XCTAssertEqual(StepUpStub.seen.filter { $0.proof != nil }.count, 1)
        }
        StepUpStub.answers["POST data/delete-range proven"] = (403, #"{"error":"step_up_invalid"}"#)
        await delete()
        XCTAssertEqual(model.problem, StepUpWords.expired)
    }

    func testAServerWithoutItSaysSo() async {
        StepUpStub.answers["GET app/config"] = (200, #"{"server":"rivolt","api_version":1,"app_login":true}"#)
        await delete()
        XCTAssertEqual(model.problem, "This needs a newer Rivolt server. Until then, use its web app.")
        StepUpStub.answers["GET app/config"] = (200, #"{"server":"rivolt","api_version":1,"app_login":false}"#)
        await delete()
        XCTAssertEqual(model.problem, StepUpWords.unavailable)
        XCTAssertEqual(StepUpStub.seen.count, 2, "nothing but the config is asked")
    }

    func testOnlyAnErrorBeforeTheServerMeansItDidNotRun() {
        XCTAssertFalse(DeleteAnswer.mayHaveRun(URLError(.notConnectedToInternet)))
        XCTAssertFalse(DeleteAnswer.mayHaveRun(APIError.server(status: 403, message: "")))
        XCTAssertTrue(DeleteAnswer.mayHaveRun(URLError(.timedOut)))
        XCTAssertTrue(DeleteAnswer.mayHaveRun(URLError(.cancelled)))
    }
}

final class DataActionsTests: XCTestCase {
    func testTheMonthsAreTheWebs() throws {
        let now = try XCTUnwrap(JSON.parseDate("2027-01-01T00:30:00Z"))
        let m = DeleteHistory.months(now: now)
        XCTAssertEqual(m.count, 37)
        XCTAssertEqual(m.prefix(3).map(\.value), ["2027-01", "2026-12", "2026-11"], "by UTC, whatever the phone's zone")
        XCTAssertEqual(m[1].label, "December 2026")
        XCTAssertEqual(m[1].start, JSON.parseDate("2026-12-01T00:00:00Z"))
        XCTAssertEqual(DeleteHistory.agree(m[1]), "I understand this permanently deletes everything before December 2026.")
    }

    func testCheckAgainReadsTheOldestDataLeft() throws {
        let before = try XCTUnwrap(JSON.parseDate("2026-07-01T00:00:00Z")), sent = Date()
        XCTAssertEqual(DeleteHistory.check(oldest: nil, before: before, sent: sent), .finished)
        XCTAssertEqual(DeleteHistory.check(oldest: before, before: before, sent: sent), .finished)
        XCTAssertEqual(DeleteHistory.check(oldest: before.addingTimeInterval(-1), before: before, sent: sent), .running)
        XCTAssertEqual(DeleteHistory.check(oldest: before.addingTimeInterval(-1), before: before, sent: sent, now: sent.addingTimeInterval(400)), .stopped)
    }

    func testADownloadThatBrokeOffIsNotHandedOn() {
        let empty = Data([0x50, 0x4B, 5, 6] + [UInt8](repeating: 0, count: 18))
        XCTAssertTrue(ExportFormat.zip.isWhole(empty))
        XCTAssertFalse(ExportFormat.zip.isWhole(Data([0x50, 0x4B, 3, 4]) + Data(count: 400)))
        XCTAssertFalse(ExportFormat.zip.isWhole(Data()))
        XCTAssertTrue(ExportFormat.json.isWhole(Data("{\"a\":1}\n".utf8)))
        XCTAssertFalse(ExportFormat.json.isWhole(Data("{\"a\":[1,".utf8)))
        XCTAssertFalse(ExportFormat.json.isWhole(Data("{\"drives\":[{\"id\":1}".utf8)), "cut right after an inner brace")
    }

    @MainActor
    func testNoFileIsWrittenOnceTheScreenIsClosed() throws {
        ShareFile.removeLeftovers()
        let screen = ExportScreen()
        XCTAssertThrowsError(try screen.file(Data("x".utf8), format: .zip))
        let left = try FileManager.default.contentsOfDirectory(atPath: FileManager.default.temporaryDirectory.path)
        XCTAssertFalse(left.contains { $0.hasPrefix("rivolt-share-") })
        screen.isOpen = true
        let f = try screen.file(Data("x".utf8), format: .zip)
        XCTAssertTrue(FileManager.default.fileExists(atPath: f.url.path))
        f.remove()
    }

    func testTheFileIsProtectedAndLeftoversGo() throws {
        let f = try ShareFile.export(Data("x".utf8), format: .zip, now: try XCTUnwrap(JSON.parseDate("2026-10-05T12:00:00Z")))
        XCTAssertEqual(f.url.lastPathComponent, "rivolt-export-2026-10-05.zip")
        XCTAssertTrue(FileManager.default.fileExists(atPath: f.url.path))
        ShareFile.removeLeftovers()
        XCTAssertFalse(FileManager.default.fileExists(atPath: f.url.path))
    }

    func testTheWordsAvoidTheBannedOnes() {
        let words = [StepUpWords.needsNewerServer, StepUpWords.unavailable, StepUpWords.expired, StepUpWords.noAnswer, StepUpWords.signInFirst, StepUpWords.demo,
                     ExportDataView.explanation, ExportDataView.closed, DeleteHistory.explanation, DeleteAccountSheet.explanation, DeleteAccountSheet.stillThere].joined(separator: " ")
        for banned in ["OK", "Normal", "safe", "secure", "towing", "metered", "exact", "measured", "nofficial"] { XCTAssertFalse(words.contains(banned), banned) }
    }
}
