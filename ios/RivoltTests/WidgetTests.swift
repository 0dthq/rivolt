import XCTest
@testable import Rivolt

private struct NoTokens: TokenStore {
    func token(for server: URL) throws -> String? { nil }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

private struct FixedToken: TokenStore {
    let value: String
    func token(for server: URL) throws -> String? { value }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

/// Answers by path, so the widget's fetch can be tested without a network.
private final class StubProtocol: URLProtocol {
    nonisolated(unsafe) static var handler: ((URLRequest) -> (Int, Data)?)?
    nonisolated(unsafe) static var seen: [URLRequest] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }

    override func startLoading() {
        Self.seen.append(request)
        guard let (code, data) = Self.handler?(request) else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let resp = HTTPURLResponse(url: request.url!, statusCode: code, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

final class WidgetModelTests: XCTestCase {
    private let chicago = TimeZone(identifier: "America/Chicago")!

    private func wire(unpriced: Int = 0, pending: Int = 0, foreign: Int = 0, newestCost: String = "null", total: Double = 71,
                      miles: Double = 812) throws -> LedgerWire {
        try JSON.decoder().decode(LedgerWire.self, from: Data("""
        {"currency":"USD","spend":{"total":\(total),"unpriced_sessions":\(unpriced),"estimate_pending_sessions":\(pending)},
         "driving":{"miles":\(miles),"cost_per_mile":0.087},"data_quality":{"currency_mismatch_excluded":\(foreign)},
         "energy":{"by_kind":{"ac":{"sessions":3,"kwh":153.5,"cost":52},"dcfc":{"sessions":2,"kwh":46,"cost":13}},
          "by_place_kind":{"home":{"ac":{"sessions":2,"kwh":144.5,"cost":52},"dcfc":{"sessions":0,"kwh":0,"cost":0}},
           "away":{"ac":{"sessions":1,"kwh":9,"cost":0},"dcfc":{"sessions":2,"kwh":46,"cost":13}},
           "unknown":{"ac":{"sessions":0,"kwh":0,"cost":0},"dcfc":{"sessions":0,"kwh":0,"cost":0}}}},
         "receipts":[
          {"kind":"dcfc","place":"away","ended_at":"2026-12-03T10:00:00Z","kwh":40,"cost":19},
          {"kind":"ac","place":"home","ended_at":"2026-12-20T10:00:00Z","kwh":44.5,"cost":5.34},
          {"kind":"ac","place":"home","ended_at":"2026-12-10T10:00:00Z","kwh":100,"cost":46.66},
          {"kind":"ac","place":"away","ended_at":"2026-12-22T10:00:00Z","kwh":9,"cost":\(newestCost)},
          {"kind":"ac","place":"home","ended_at":"2026-12-23T10:00:00Z","kwh":0.04,"cost":null}
         ]}
        """.utf8))
    }

    private func make(_ w: LedgerWire, gas: Double = 4, mpg: Double = 20) -> WidgetSnapshot {
        WidgetSnapshot.make(month: w, gasPrice: gas, mpg: mpg, start: .now, clock: .now)
    }

    func testDistancesOverAThousandHaveTheirSeparator() throws {
        let charging = WidgetWords(s: make(try wire(miles: 1307))).charging
        XCTAssertTrue(charging.contains(","), charging)
    }

    func testTheMonthAndTheLastPricedCharge() throws {
        let s = make(try wire())
        XCTAssertEqual(s.spend, 71)
        XCTAssertEqual(s.last, .init(cost: nil, kwh: 9, atHome: false, fast: false), "the newest charge that added something, priced or not")
        XCTAssertEqual(WidgetWords(s: s).lastCost, "No price")
        XCTAssertEqual(s.homeSpend, 52, accuracy: 0.001)
        XCTAssertEqual(s.fastSpend, 13, "the server's split, not the receipts added up (19)")
        XCTAssertEqual(s.gasSaved, 91)
        let words = WidgetWords(s: s)
        XCTAssertEqual(words.total, "$71")
        XCTAssertEqual(words.gas, "$91 less than gas")
        XCTAssertEqual(words.split, "Home $52 · Fast $13")
    }

    func testNoGasComparisonWhenItCannotBeSaid() throws {
        XCTAssertNil(make(try wire(unpriced: 1)).gasSaved, "part of the month has no price")
        XCTAssertNil(make(try wire(pending: 1)).gasSaved, "a charge is waiting for its estimate")
        XCTAssertNil(make(try wire(foreign: 1)).gasSaved, "a charge is in another currency")
        XCTAssertNil(make(try wire(miles: 0)).gasSaved)
        XCTAssertNil(make(try wire(), gas: 0).gasSaved, "the user hid the comparison")
        XCTAssertNil(make(try wire(), mpg: 0).gasSaved)
        XCTAssertNil(make(try wire(total: 162)).gasSaved, "gas would not have cost more")
        XCTAssertNil(WidgetSnapshot.gasSaved(currency: "EUR", spend: 71, unpriced: false, miles: 812, gasPrice: 4, mpg: 20))
    }

    func testTheLockScreenNamesTheMonthAndSaysWhatTheNumberIs() {
        let s = WidgetSnapshot.sample
        let words = WidgetWords(s: s)
        XCTAssertEqual(words.lockTitle, "\(words.month) $71")
        XCTAssertTrue(words.spoken(at: s.month).hasPrefix("This month's charging cost, \(words.month), $71"))
        XCTAssertTrue(words.spoken(at: s.month.addingTimeInterval(45 * 24 * 3600)).hasPrefix("\(words.month) charging cost, $71"))
    }

    func testAnUnpricedMonthIsNotShownAsFree() throws {
        XCTAssertEqual(WidgetWords(s: make(try wire(unpriced: 2, total: 0))).total, "No price")
    }

    func testOldFiguresSayWhenTheyWereRead() {
        var s = WidgetSnapshot.sample
        s.fetched = Date(timeIntervalSince1970: 1_800_000_000)
        XCTAssertFalse(s.isStale(at: s.fetched.addingTimeInterval(3600)))
        XCTAssertTrue(s.isStale(at: s.fetched.addingTimeInterval(25 * 3600)))
        XCTAssertTrue(s.ageText(at: s.fetched.addingTimeInterval(48 * 3600)).hasPrefix("Updated"))
        let entries = WidgetTimelineBuilder.entries(.data(s), at: s.fetched.addingTimeInterval(23 * 3600))
        XCTAssertEqual(entries.count, 2, "one more entry when the figures turn old")
        XCTAssertEqual(WidgetTimelineBuilder.entries(.signedOut, at: s.fetched).count, 1)
    }

    func testTheStoredSnapshotCarriesNoPlaceOrIdentity() throws {
        let json = String(decoding: try JSONEncoder().encode(make(try wire())), as: UTF8.self).lowercased()
        for forbidden in ["vin", "\"lat", "\"lon", "name", "location"] { XCTAssertFalse(json.contains(forbidden), "\(forbidden): \(json)") }
    }
}

final class WidgetStoreTests: XCTestCase {
    private func store() -> WidgetStore {
        WidgetStore(defaults: UserDefaults(suiteName: "rivolt.tests.widget.\(UUID().uuidString)")!)
    }

    private let server = URL(string: "https://rivolt.dev")!

    func testRoundTripAndClear() {
        let s = store()
        s.setSession(vehicleID: "veh-123", server: server, scoped: false)
        s.save(.sample)
        XCTAssertEqual(s.vehicleID, "veh-123")
        XCTAssertEqual(s.server, server)
        XCTAssertEqual(s.snapshot, .sample)
        s.clear()
        XCTAssertNil(s.vehicleID)
        XCTAssertNil(s.server)
        XCTAssertNil(s.snapshot)
    }

    func testAnotherServerOrTruckDropsTheOldNumbers() {
        let s = store()
        s.setSession(vehicleID: "veh-1", server: server, scoped: false)
        s.save(.sample)
        s.setSession(vehicleID: "veh-1", server: server, scoped: false)
        XCTAssertNotNil(s.snapshot, "the same truck keeps its snapshot")
        s.setSession(vehicleID: "veh-2", server: server, scoped: false)
        XCTAssertNil(s.snapshot)
        s.save(.sample)
        s.setSession(vehicleID: "veh-2", server: URL(string: "https://rivolt.example.com")!, scoped: false)
        XCTAssertNil(s.snapshot)
    }

    func testASecondTruckScopesTheFiguresAndDropsTheAccountWideOnes() {
        let s = store()
        s.setSession(vehicleID: "veh-1", server: server, scoped: false)
        s.save(.sample)
        s.setSession(vehicleID: "veh-1", server: server, scoped: true)
        XCTAssertTrue(s.scoped)
        XCTAssertNil(s.snapshot)
    }

    func testABadVehicleIdIsNeverStored() {
        let s = store()
        s.setSession(vehicleID: "../../etc", server: server, scoped: false)
        XCTAssertNil(s.vehicleID)
    }

    func testResolverKeepsTheLastKnownOnAFailureAndClearsOnRefusal() {
        let s = store()
        s.setSession(vehicleID: "veh-1", server: server, scoped: false)
        XCTAssertEqual(WidgetResolver.resolve(.failed, store: s), .unavailable)
        XCTAssertEqual(WidgetResolver.resolve(.snapshot(.sample), store: s), .data(.sample))
        XCTAssertEqual(WidgetResolver.resolve(.failed, store: s), .data(.sample), "a failed refresh shows the last values")
        XCTAssertEqual(WidgetResolver.resolve(.revoked, store: s), .signedOut)
        XCTAssertNil(s.snapshot)
        XCTAssertNil(s.vehicleID)
        s.save(.sample)
        XCTAssertEqual(WidgetResolver.resolve(.signedOut, store: s), .signedOut)
        XCTAssertNil(s.snapshot)
    }
}

final class WidgetFetchTests: XCTestCase {
    private let server = URL(string: "https://rivolt.dev")!

    private func session() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [StubProtocol.self]
        return URLSession(configuration: c)
    }

    private func store() -> WidgetStore {
        let s = WidgetStore(defaults: UserDefaults(suiteName: "rivolt.tests.widgetfetch.\(UUID().uuidString)")!)
        s.setSession(vehicleID: "veh-1", server: server, scoped: false)
        return s
    }

    override func setUp() {
        StubProtocol.handler = nil
        StubProtocol.seen = []
    }

    private static let month = Data(#"{"currency":"USD","spend":{"total":71},"driving":{"miles":812,"cost_per_mile":0.087},"receipts":[]}"#.utf8)
    private static let charging = Data(#"{"gas_price_per_gallon":4,"comparison_mpg":20}"#.utf8)

    private func answer(month: Int = 200, settings: Int = 200) {
        StubProtocol.handler = { req in
            switch req.url?.path {
            case "/api/ledger/monthly": return (month, Self.month)
            case "/api/settings/charging": return (settings, Self.charging)
            default: return nil
            }
        }
    }

    private func load(_ s: WidgetStore? = nil) async -> WidgetFetch.Outcome {
        await WidgetFetch.load(store: s ?? store(), tokens: FixedToken(value: "tok"), session: session(),
                               clock: Date(timeIntervalSince1970: 1_798_761_600), timeZone: TimeZone(identifier: "America/Chicago")!)
    }

    func testOnlyAnAccountWithTwoTrucksAsksForOneTruck() async {
        for scoped in [false, true] {
            StubProtocol.seen = []
            answer()
            let s = store()
            s.setSession(vehicleID: "veh-1", server: server, scoped: scoped)
            _ = await load(s)
            let month = StubProtocol.seen.first { $0.url?.path == "/api/ledger/monthly" }?.url?.query ?? ""
            XCTAssertEqual(month.contains("vehicle_id=veh-1"), scoped, month)
        }
    }

    func testIdsAndRequestsStayOnTheTokensOrigin() {
        XCTAssertTrue(WidgetFetch.validID("a1b2-c3_d4"))
        for bad in ["", "../x", "a/b", "a?b", "a b", "é", String(repeating: "a", count: 65)] { XCTAssertFalse(WidgetFetch.validID(bad), bad) }
        let ok = WidgetFetch.request("/api/state/veh-1", server: server, token: "tok")
        XCTAssertEqual(ok?.url?.absoluteString, "https://rivolt.dev/api/state/veh-1")
        XCTAssertEqual(ok?.value(forHTTPHeaderField: "Authorization"), "Bearer tok")
        XCTAssertEqual(ok?.httpMethod, "GET")
        for bad in ["/other", "//evil.example/api/x", "/api/x?y=1", "/api/x#y", "api/x", "https://evil.example/api/x"] {
            XCTAssertNil(WidgetFetch.request(bad, server: server, token: "tok"), bad)
        }
    }

    func testNoTokenIsSignedOutAndAsksNothing() async {
        let outcome = await WidgetFetch.load(store: store(), tokens: NoTokens(), session: session())
        XCTAssertEqual(outcome, .signedOut)
        XCTAssertTrue(StubProtocol.seen.isEmpty)
    }

    func testNoServerSetMeansSignedOutEvenWithATokenForTheDefaultServer() async {
        answer()
        let empty = WidgetStore(defaults: UserDefaults(suiteName: "rivolt.tests.widgetfetch.empty.\(UUID().uuidString)")!)
        let outcome = await load(empty)
        XCTAssertEqual(outcome, .signedOut)
        XCTAssertTrue(StubProtocol.seen.isEmpty, "nothing is requested without a server")
    }

    func testReadsTheMonthAndTheSettingsOnTheServerOnly() async throws {
        answer()
        let outcome = await load()
        guard case .snapshot(let s) = outcome else { return XCTFail("expected a snapshot, got \(outcome)") }
        XCTAssertEqual(s.spend, 71)
        XCTAssertEqual(s.gasSaved, 91)
        XCTAssertEqual(Set(StubProtocol.seen.compactMap { $0.url?.host }), ["rivolt.dev"])
        XCTAssertEqual(Set(StubProtocol.seen.compactMap { $0.url?.path }), ["/api/ledger/monthly", "/api/settings/charging"])
        // 2027-01-01 00:00 UTC is still December in Chicago.
        let query = StubProtocol.seen.first { $0.url?.path == "/api/ledger/monthly" }?.url?.query
        XCTAssertEqual(query, "month=2026-12&tz=America/Chicago")
        XCTAssertTrue(StubProtocol.seen.allSatisfy { $0.httpMethod == "GET" && $0.value(forHTTPHeaderField: "Authorization") == "Bearer tok" })
    }

    func testAnUnauthorizedOrForbiddenSessionIsRevoked() async {
        for code in [401, 403] {
            answer(month: code)
            let month = await load()
            XCTAssertEqual(month, .revoked, "month \(code)")
            answer(settings: code)
            let settings = await load()
            XCTAssertEqual(settings, .revoked, "settings \(code)")
        }
    }

    func testWithoutTheSettingsTheMonthStillShows() async {
        answer(settings: 500)
        let outcome = await load()
        guard case .snapshot(let s) = outcome else { return XCTFail("expected a snapshot, got \(outcome)") }
        XCTAssertNil(s.gasSaved)
    }

    func testAServerErrorOrNoNetworkIsAFailureNotAnEmptyWidget() async {
        answer(month: 500)
        let serverError = await load()
        XCTAssertEqual(serverError, .failed)
        StubProtocol.handler = nil
        let offline = await load()
        XCTAssertEqual(offline, .failed)
    }
}
