import XCTest
@testable import Rivolt

/// A one-day plan gets 60 s, a trip by days 100 s; everything else keeps the 15 s / 30 s the phone uses on cellular.
final class PlannerTimeoutTests: XCTestCase {
    private final class Recorder: URLProtocol, @unchecked Sendable {
        nonisolated(unsafe) static var seen: [URLRequest] = []
        nonisolated(unsafe) static var answer: (status: Int, body: String, headers: [String: String]) = (200, "{}", [:])
        override class func canInit(with request: URLRequest) -> Bool { true }
        override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
        override func startLoading() {
            Self.seen.append(request)
            let r = HTTPURLResponse(url: request.url!, statusCode: Self.answer.status, httpVersion: nil,
                                    headerFields: Self.answer.headers.merging(["Content-Type": "application/json"]) { a, _ in a })!
            client?.urlProtocol(self, didReceive: r, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(Self.answer.body.utf8))
            client?.urlProtocolDidFinishLoading(self)
        }
        override func stopLoading() {}
    }

    private struct Token: TokenStore {
        func token(for server: URL) throws -> String? { "t" }
        func setToken(_ token: String, for server: URL) throws {}
        func deleteToken(for server: URL) throws {}
    }

    func testOnlyThePlanCallsGetTheLongRequestTimeout() async throws {
        Recorder.seen = []
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Recorder.self]
        let client = APIClient(baseURL: URL(string: "https://example.invalid")!, tokens: Token(), session: URLSession(configuration: config))
        let wp = [TripPlanWaypoint(latitude: 41.5, longitude: -81.7, waypointType: "origin"),
                  TripPlanWaypoint(latitude: 39.7, longitude: -105.0, waypointType: "destination")]
        _ = try? await client.planTrip(TripPlanRequest(waypoints: wp))
        _ = try? await client.planMultiday(TripMultidayRequest(
            startAt: "2026-11-12T12:00:00Z", tz: "America/New_York",
            origin: TripPoint(lat: 41.5, lon: -81.7), days: [TripDayRequest(end: TripPoint(lat: 39.7, lon: -105.0))]))
        _ = try? await client.vehicles()
        let byPath = Dictionary(uniqueKeysWithValues: Recorder.seen.map { ($0.url!.path, $0.timeoutInterval) })
        XCTAssertEqual(byPath["/api/trips/plan"], 60)
        XCTAssertEqual(byPath["/api/trips/plan-multiday"], 100, "the server may take 95 s")
        XCTAssertEqual(byPath["/api/vehicles"], 15, "other calls keep the 15 s")
    }

    /// Both are a 503 with a Retry-After; only the class tells them apart, whatever the server's sentence is.
    func testABusyAccountIsNotAReconnect() async throws {
        defer { Recorder.answer = (200, "{}", [:]) }
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [Recorder.self]
        let client = APIClient(baseURL: URL(string: "https://example.invalid")!, tokens: Token(), session: URLSession(configuration: config))
        let body = TripPlanRequest(waypoints: [TripPlanWaypoint(latitude: 41.5, longitude: -81.7, waypointType: "origin")])
        for (cls, want) in [("busy", "Rivolt is still working on your other requests."), ("outage", "Reconnecting to Rivian.")] {
            Recorder.answer = (503, #"{"error":"x","class":"\#(cls)"}"#, ["Retry-After": "5"])
            do {
                _ = try await client.planTrip(body)
                XCTFail("a 503 is an error")
            } catch {
                XCTAssertEqual(TripPlanLogic.failure(error), want + " Nothing is wrong with your trip. Try again in a moment.")
                guard case APIError.server(503, _, 5) = error else { XCTFail("still a 503 to try once more"); continue }
            }
        }
    }

    func testTheLongLimitsAreWhatTheServerNeeds() {
        XCTAssertEqual(APIClient.longRequestTimeout, 60)
        XCTAssertEqual(APIClient.daysRequestTimeout, 100)
        XCTAssertGreaterThan(APIClient.longResourceTimeout, APIClient.daysRequestTimeout, "the session's own limit doesn't cut it off sooner")
    }
}
