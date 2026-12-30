import SwiftUI
import XCTest
@testable import Rivolt

private final class NextStopStub: URLProtocol {
    nonisolated(unsafe) static var asked = 0
    nonisolated(unsafe) static var puts: [String] = []
    nonisolated(unsafe) static var refuse = false

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        let next = request.url!.path.hasSuffix("next-stop"), put = next && request.httpMethod == "PUT"
        if next, !put { Self.asked += 1 }
        if put { Self.puts.append(Self.body(request)) }
        let resp = HTTPURLResponse(url: request.url!, statusCode: put && Self.refuse ? 500 : 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((next ? #"{"on":\#(put),"stops":2}"# : #"{"id":"u","username":"sam"}"#).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    private static func body(_ request: URLRequest) -> String {
        if let d = request.httpBody { return String(decoding: d, as: UTF8.self) }
        guard let s = request.httpBodyStream else { return "" }
        s.open()
        defer { s.close() }
        var buffer = [UInt8](repeating: 0, count: 1024)
        let n = s.read(&buffer, maxLength: buffer.count)
        return String(decoding: buffer.prefix(max(n, 0)), as: UTF8.self)
    }
}

private final class NextStopToken: TokenStore, @unchecked Sendable {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
final class NextStopSectionTests: XCTestCase {
    private func signedIn() async throws -> AppState {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [NextStopStub.self]
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "next-stop-\(UUID().uuidString)"))
        let state = AppState(tokens: NextStopToken(), defaults: defaults, session: URLSession(configuration: c))
        await state.bootstrap()
        (NextStopStub.asked, NextStopStub.puts, NextStopStub.refuse) = (0, [], false)
        return state
    }

    private func trip(updated: String) throws -> SavedTrip {
        try JSON.decoder().decode(SavedTrip.self, from: Data(#"{"id":"t1","name":"Home to Omaha","updated_at":"\#(updated)"}"#.utf8))
    }

    private func waitForReads(_ n: Int) async throws {
        for _ in 0..<50 where NextStopStub.asked < n { try await Task.sleep(for: .milliseconds(100)) }
    }

    /// The section has nothing to show until the server answers, so it must ask while it is still empty; and again once the
    /// trip has been updated, whose new plan may have other charge stops.
    func testTheSectionAsksWhileEmptyAndAgainAfterAnUpdate() async throws {
        let state = try await signedIn()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let before = try trip(updated: "2026-12-01T10:00:00Z"), after = try trip(updated: "2026-12-01T11:00:00Z")
        let host = UIHostingController(rootView: AnyView(VStack { NextStopSection(saved: before) }.environment(state)))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        try await waitForReads(1)
        XCTAssertEqual(NextStopStub.asked, 1)
        host.rootView = AnyView(VStack { NextStopSection(saved: after) }.environment(state))
        try await waitForReads(2)
        XCTAssertEqual(NextStopStub.asked, 2)
    }

    func testTurningItOnSendsItAndOnlyOneSaveRunsAtATime() async throws {
        let state = try await signedIn(), model = NextStopModel()
        await model.load(savedID: "t1", client: state.client)
        XCTAssertEqual(model.value, NextStopSwitch(on: false, stops: 2))
        async let first: Void = model.set(true, client: state.client)
        async let second: Void = model.set(false, client: state.client)
        _ = await (first, second)
        XCTAssertEqual(NextStopStub.puts, [#"{"on":true}"#])
        XCTAssertEqual(model.value?.on, true)
        XCTAssertFalse(model.saving)
    }

    func testAFailedSaveTurnsItBackAndSaysSo() async throws {
        let state = try await signedIn(), model = NextStopModel()
        await model.load(savedID: "t1", client: state.client)
        NextStopStub.refuse = true
        await model.set(true, client: state.client)
        XCTAssertEqual(model.value?.on, false)
        XCTAssertTrue(model.failed)
        XCTAssertFalse(model.saving)
    }
}
