import SwiftUI
import XCTest
@testable import Rivolt

private final class NextStopStub: URLProtocol {
    nonisolated(unsafe) static var asked = 0

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        let next = request.url!.path.hasSuffix("next-stop")
        if next { Self.asked += 1 }
        let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((next ? #"{"on":false,"stops":2}"# : #"{"id":"u","username":"sam"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class NextStopToken: TokenStore, @unchecked Sendable {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
final class NextStopSectionTests: XCTestCase {
    /// The section has nothing to show until the server answers, so it must ask while it is still empty.
    func testTheSectionAsksTheServerBeforeItHasAnythingToShow() async throws {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [NextStopStub.self]
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "next-stop-\(UUID().uuidString)"))
        let state = AppState(tokens: NextStopToken(), defaults: defaults, session: URLSession(configuration: c))
        await state.bootstrap()
        let saved = try JSON.decoder().decode(SavedTrip.self, from: Data(#"{"id":"t1","name":"Home to Omaha"}"#.utf8))
        NextStopStub.asked = 0
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = UIHostingController(rootView: VStack { NextStopSection(saved: saved) }.environment(state))
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        for _ in 0..<50 where NextStopStub.asked == 0 { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertGreaterThan(NextStopStub.asked, 0)
    }
}
