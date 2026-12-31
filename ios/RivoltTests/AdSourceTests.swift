import XCTest
@testable import Rivolt

private final class AdStub: URLProtocol {
    nonisolated(unsafe) static var sent: [String] = []
    nonisolated(unsafe) static var status = 204

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.sent.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")")
        let resp = HTTPURLResponse(url: request.url!, statusCode: Self.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private struct NoToken: TokenStore {
    func token(for server: URL) throws -> String? { "session" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

/// Apple's ad token is read and sent only when the server asks for it, and a failure stays inside.
final class AdSourceTests: XCTestCase {
    private func client() -> APIClient {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [AdStub.self]
        AdStub.sent = []
        AdStub.status = 204
        return APIClient(baseURL: URL(string: "https://example.invalid")!, tokens: NoToken(), session: URLSession(configuration: c))
    }

    private func me(wanted: Bool?) -> AuthUser {
        AuthUser(username: "sam", userId: "u", adSourceWanted: wanted)
    }

    func testSendsOnceAskedFor() async {
        await AdSource.send(me(wanted: true), client: client(), token: { "apple-token" })
        XCTAssertEqual(AdStub.sent, ["POST /api/app/ad-source"])
    }

    func testDoesNotReadTheTokenUnlessAskedFor() async {
        let c = client()
        for answer in [me(wanted: false), me(wanted: nil), nil] {
            await AdSource.send(answer, client: c, token: { XCTFail("read Apple's token"); return "t" })
        }
        XCTAssertEqual(AdStub.sent, [])
    }

    /// The server refuses writes until the Terms are accepted, and nothing is sent about a person before that.
    func testWaitsForTheTerms() async {
        var unaccepted = me(wanted: true)
        unaccepted.terms = .init(current: "2026-12-30", accepted: nil, isRequired: true)
        await AdSource.send(unaccepted, client: client(), token: { XCTFail("read Apple's token"); return "t" })
        XCTAssertEqual(AdStub.sent, [])
    }

    func testFailuresStayInside() async {
        struct NoAds: Error {}
        let c = client()
        await AdSource.send(me(wanted: true), client: c, token: { throw NoAds() })
        XCTAssertEqual(AdStub.sent, [])
        AdStub.status = 500
        await AdSource.send(me(wanted: true), client: c, token: { "t" })
        XCTAssertEqual(AdStub.sent, ["POST /api/app/ad-source"])
    }
}
