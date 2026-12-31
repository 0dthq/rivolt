#if DEBUG
import Foundation

/// A launch for the UI tests (RivoltUITests): the app signed in, talking to no server. The test sets RIVOLT_UITEST_FIXTURES to the directories of JSON
/// answers, colon-separated, the first that has a file winning (the UI tests' own, then the unit tests' fixtures), and every request the app makes is answered from them in the app's own URLSession: an
/// unknown path is a 404, so nothing reaches a real server. Debug builds only: Release has none of this.
enum UITestLaunch {
    static let variable = "RIVOLT_UITEST_FIXTURES"
    /// An account with no vehicle yet: the vehicles list is empty and the discovery answer is this state (looking, none, reauth), for the connect screen.
    static let noTruckVariable = "RIVOLT_UITEST_NO_TRUCK"
    /// With the no-truck fixture: the account is on the free tier of a server that bills (me_plan_free), so the Rivolt Pro entry shows.
    static let billingVariable = "RIVOLT_UITEST_BILLING"
    /// Every truck's status read fails (a 503, as when Rivian is down), for Home's failed-read screen.
    static let stateFailsVariable = "RIVOLT_UITEST_STATE_FAILS"
    /// With the no-truck fixture: Check again lands on a server that does not hold the account (503, Retry-After 1), for "checking".
    static let refreshUnheldVariable = "RIVOLT_UITEST_REFRESH_UNHELD"
    /// With the no-truck fixture: Check again is refused (429, the one forced lookup per 10 minutes), and from then on discovery answers looking, so the
    /// same tap that is refused also moves the card.
    static let refreshLimitedVariable = "RIVOLT_UITEST_REFRESH_LIMITED"
    /// A new account that has not accepted the Terms ("new"), or one that accepted an older version ("updated"): me says required and every data
    /// route answers 403 terms_required until the app's accept call, which is then recorded for the rest of the launch.
    static let termsVariable = "RIVOLT_UITEST_TERMS"
    /// The Pro-only model (docs/PRO_ONLY_MODEL.md): "trial" (5 days left, so the banner shows), "trial_unstarted", "grace", "grace_founding" (4 days
    /// left) or "paused" (every own-data route answers 402 pro_required, reason paused, as the server's paused gate does; the live trip links list answers).
    static let planPhaseVariable = "RIVOLT_UITEST_PLAN_PHASE"

    /// The two deletes behind a new sign-in get no answer ("noanswer"): the connection drops after the app has sent one.
    static let stepUpVariable = "RIVOLT_UITEST_STEPUP"

    /// The directories to answer from, or nil on a normal launch.
    static var directories: [URL]? {
        guard let raw = ProcessInfo.processInfo.environment[variable], !raw.isEmpty else { return nil }
        return raw.split(separator: ":").map { URL(fileURLWithPath: String($0), isDirectory: true) }
    }

    /// Xcode has the app copy every log line, XCTest's own among them, to a terminal that xcodebuild reads. When xcodebuild reads slowly or not at all,
    /// the write blocks the main thread and every UI query hangs. Here a line that does not fit is dropped instead.
    private static func neverWaitForTheLogReader() {
        for fd in [STDOUT_FILENO, STDERR_FILENO] {
            let flags = fcntl(fd, F_GETFL)
            if flags >= 0 { _ = fcntl(fd, F_SETFL, flags | O_NONBLOCK) }
        }
    }

    /// The app's state for a UI-test launch: signed in, every call answered from the fixtures.
    @MainActor
    static func makeState() -> AppState? {
        guard let dirs = directories else { return nil }
        neverWaitForTheLogReader()
        FixtureURLProtocol.directories = dirs
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [FixtureURLProtocol.self]
        let defaults = UserDefaults(suiteName: "rivolt-uitest") ?? .standard
        defaults.removePersistentDomain(forName: "rivolt-uitest")
        defaults.set("https://uitest.invalid", forKey: "rivolt.server_url")
        tapNotifications()
        return AppState(tokens: FixtureTokens(), defaults: defaults, session: URLSession(configuration: config))
    }

    /// A tapped notification, by the target the server stores (`/plan?trip=…`). RIVOLT_UITEST_TAP is there before the app draws anything, as
    /// on a launch from the tap; RIVOLT_UITEST_TAP_FILE is a later tap, read once the test has made that file.
    @MainActor
    private static func tapNotifications() {
        let env = ProcessInfo.processInfo.environment
        if let target = env["RIVOLT_UITEST_TAP"] { NotificationManager.shared.pendingRoute = .parse(target) }
        guard let path = env["RIVOLT_UITEST_TAP_FILE"] else { return }
        Task { @MainActor in
            while !Task.isCancelled {
                if let target = try? String(contentsOfFile: path, encoding: .utf8) {
                    NotificationManager.shared.pendingRoute = .parse(target)
                    return
                }
                try? await Task.sleep(for: .milliseconds(200))
            }
        }
    }
}

/// The browser of a UI test: the person signed in and said yes.
struct FixtureAuthenticator: WebAuthenticator {
    func authenticate(start: URL, callback: SignInCallback) async throws -> URL { URL(string: "rivolt://auth?code=\(String(repeating: "a", count: 43))")! }
}

/// The phone's passkey sheet, said yes to.
struct FixturePasskeyCreator: PasskeyCreator {
    func site(for server: URL) -> String? { "uitest.invalid" }
    func create(_ key: PasskeyCreation.PublicKey) async throws -> JSONValue { SystemPasskeyCreator.credential(id: Data([1]), clientData: Data([2]), attestation: Data([3])) }
}

/// A session that is always there, for one made-up server.
final class FixtureTokens: TokenStore, @unchecked Sendable {
    func token(for server: URL) throws -> String? { "uitest-token" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

final class FixtureURLProtocol: URLProtocol {
    nonisolated(unsafe) static var directories: [URL] = []
    nonisolated(unsafe) static var passkeys = ["k1"]
    /// The names given to passkeys (the rename).
    nonisolated(unsafe) static var passkeyNames = ["k1": "Example laptop", "k2": "Example iPhone"]
    /// Settings as the server keeps them: what was sent is in the next answer.
    nonisolated(unsafe) static var engagement: [String: Any] = ["weekly_recap": false, "trip_recap": false, "plug_threshold_pct": 40, "plug_remind_at": "20:00",
                                                                "timezone": "America/Los_Angeles", "timezone_stored": true, "r2_arrival_month": NSNull()]
    nonisolated(unsafe) static var switches = ["onboarding-email": true, "rivian-expiry-email": true, "ambient-temp": false]
    nonisolated(unsafe) static var receiptsOn = false
    nonisolated(unsafe) static var rivianDisconnected = false
    nonisolated(unsafe) static var othersSignedOut = false
    /// Set once the refresh call was answered (see refreshLimitedVariable).
    nonisolated(unsafe) static var refreshed = false
    nonisolated(unsafe) static var rivianSignedIn = false
    /// With the Terms fixture: the app's accept call has been made.
    nonisolated(unsafe) static var termsAccepted = false
    /// With `-uitest-money`: the home rate was saved, so the savings answer has figures.
    nonisolated(unsafe) static var moneyRateSet = false
    /// The routes the server's Terms gate refuses: every /api route but sign-in (auth) and the public config. (By path components, not spelled as
    /// a path: the contract test reads path literals here as calls the server must have.)
    static func termsGated(_ url: URL) -> Bool {
        let c = Array(url.pathComponents.dropFirst())
        return c.first == "api" && c.count > 1 && c[1] != "auth" && c[1] != "config"
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    /// A save a test is holding (RIVOLT_UITEST_HOLD_SAVE) must not run into the app's own request limit while the test gets on with it.
    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        guard request.httpMethod == "PUT", ProcessInfo.processInfo.environment["RIVOLT_UITEST_HOLD_SAVE"] != nil else { return request }
        var held = request
        held.timeoutInterval = 120
        return held
    }

    /// With `-uitest-planner-gated`: the account "buys Pro" when the test creates the file named by RIVOLT_UITEST_BOUGHT_PRO_FILE.
    static var boughtPro: Bool {
        guard let path = ProcessInfo.processInfo.environment["RIVOLT_UITEST_BOUGHT_PRO_FILE"] else { return false }
        return FileManager.default.fileExists(atPath: path)
    }

    /// The time of the truck's newest reading in the charging, driving and parked answers: now, or RIVOLT_UITEST_AGE_S seconds ago.
    private static var readAt: Date { Date().addingTimeInterval(-(ProcessInfo.processInfo.environment["RIVOLT_UITEST_AGE_S"].flatMap(Double.init) ?? 0)) }

    /// The answer's file for a path, or nil (a 404).
    static func file(method: String, path: String) -> String? {
        switch (method, path) {
        case ("GET", "/api/insights/efficiency") where ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "efficiency"
        // The iPhone elevation chart is a preview-only design (design_preview key ios_elevation): on only when the UI test asks.
        case ("GET", "/api/config") where ProcessInfo.processInfo.arguments.contains("-uitest-ios-elevation"):
            return ProcessInfo.processInfo.arguments.contains("-uitest-now-v2") ? "config_now_v2_elevation" : "config_ios_elevation"
        // The planner's forecast radar (design_preview key plan_forecast_map, Pro): the server has radar, a forecast for the trip's first four hours and the key on.
        case ("GET", "/api/config") where ProcessInfo.processInfo.arguments.contains("-uitest-forecast") || ProcessInfo.processInfo.arguments.contains("-uitest-forecast-long"): return "config_forecast"
        case ("GET", "/api/maps/radar/frame") where ProcessInfo.processInfo.arguments.contains("-uitest-forecast") || ProcessInfo.processInfo.arguments.contains("-uitest-forecast-long"): return "radar_frame"
        // The same, with a trip that runs eight hours and a forecast of nine, so the scrubber has hours 1 to 6 to stop on.
        case ("GET", "/api/maps/forecast-radar/hours") where ProcessInfo.processInfo.arguments.contains("-uitest-forecast-long"): return "forecast_hours_long"
        case ("GET", "/api/trips/saved") where ProcessInfo.processInfo.arguments.contains("-uitest-forecast-long"): return "trip_saved_list_long"
        case ("GET", "/api/maps/forecast-radar/hours") where ProcessInfo.processInfo.arguments.contains("-uitest-forecast"): return "forecast_hours"
        // The first-run setup sheet (`-uitest-setup`): an account with no home and no rate, a truck with a fix, the geocoder's place and the state average.
        // A set answers with the saved thing; the sheet shows the server's own answer. `-uitest-setup-home-set` starts with the home already saved.
        case ("GET", "/api/settings/home-location") where ProcessInfo.processInfo.arguments.contains("-uitest-setup"):
            return ProcessInfo.processInfo.arguments.contains("-uitest-setup-home-set") ? "setup_home_set" : "setup_home_unset"
        case ("PUT", "/api/settings/home-location") where ProcessInfo.processInfo.arguments.contains("-uitest-setup"): return "setup_home_set"
        case ("GET", "/api/settings/charging") where ProcessInfo.processInfo.arguments.contains("-uitest-setup"): return "setup_rates_unset"
        case ("PATCH", "/api/settings/charging") where ProcessInfo.processInfo.arguments.contains("-uitest-setup"): return "setup_rates_state"
        case ("POST", _) where ProcessInfo.processInfo.arguments.contains("-uitest-setup") && path.hasSuffix("/home-location/place"): return "setup_place"
        case ("GET", "/api/settings/charging/state-price") where ProcessInfo.processInfo.arguments.contains("-uitest-setup"): return "setup_state_price"
        case ("GET", _) where ProcessInfo.processInfo.arguments.contains("-uitest-setup") && path.contains("/state/"): return "setup_truck_state"
        // Money with a month of receipts and no home rate for the off-peak savings (`-uitest-money`): its links open the phone's own rate screens.
        case ("GET", "/api/ledger/monthly") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return "ledger_monthly"
        case ("GET", "/api/ledger/summary") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return "ledger_summary"
        case ("GET", "/api/ledger/savings") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return Self.moneyRateSet ? "ledger_savings" : "money_savings_needs_rate"
        case ("GET", "/api/settings/charging") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return "settings_charging"
        // A home rate and no off-peak hours (Money's card), and one notice (Now's banner).
        case ("GET", "/api/settings/charging/offpeak") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return "settings_offpeak_empty"
        case ("GET", "/api/notices") where ProcessInfo.processInfo.arguments.contains("-uitest-money"): return "money_notices"
        case ("PATCH", "/api/settings/charging") where ProcessInfo.processInfo.arguments.contains("-uitest-money"):
            Self.moneyRateSet = true
            return "settings_charging"
        case ("GET", "/api/auth/me"): return ProcessInfo.processInfo.arguments.contains("-uitest-planner-gated") ? (Self.boughtPro ? (ProcessInfo.processInfo.arguments.contains("-uitest-fake-purchase") ? "me_plan_subscriber_apple" : "me_plan_subscriber") : "me_plan_free_planner_pro") : "me"
        case ("GET", "/api/vehicles"): return "vehicles"
        case ("GET", "/api/trips/saved"): return "trip_saved_list"
        // The place search: a charger-list hotel (EV charging) and a plain Photon row.
        case ("GET", "/api/geocode"): return "geocode_hotel"
        case ("POST", _) where path.hasPrefix("/api/trips/saved/") && path.hasSuffix("/receipt"): return "trip_receipt"
        case ("GET", "/api/settings/planner"): return "settings_planner"
        case ("GET", "/api/app/config"): return "app_config"
        // The public pages the app draws (Settings, About).
        case ("GET", _) where path.contains("/app/pages/"): return "page_" + (path.split(separator: "/").last ?? "")
        // The preview-only designs: off unless the UI test asks for the theme switch.
        case ("GET", "/api/config"): let args = ProcessInfo.processInfo.arguments
            return args.contains("-uitest-charging") ? "config_now_charge" : args.contains("-uitest-driving") ? "config_now_drive" : args.contains("-uitest-parked") ? "config_now_parked" : args.contains("-uitest-trip-receipt") ? "config_trip_receipt" : args.contains("-uitest-whole-trip") ? "config_whole_trip" : args.contains("-uitest-share-map") ? "config_share_map" : args.contains("-uitest-now-v2") ? "config_now_v2" : args.contains("-uitest-theme-switch") ? "config_theme_switch" : nil
        // The round-trip launch: one merged drive of three real legs (a zero-distance stub between two of them left out), each leg's own route and the samples.
        case ("GET", "/api/activity") where ProcessInfo.processInfo.arguments.contains("-uitest-round-trip"): return "activity_round_trip"
        case ("GET", "/api/samples") where ProcessInfo.processInfo.arguments.contains("-uitest-charge-curve"): return "samples_charge_curve"
        case ("GET", "/api/samples") where ProcessInfo.processInfo.arguments.contains("-uitest-round-trip"): return "samples_round_trip"
        // The road trips list and one whole trip, with its drives, charges and routes; a name saved is answered as kept.
        case ("GET", "/api/ledger/trips") where ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "road_trips"
        case ("GET", "/api/activity") where ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip_activity"
        case ("GET", "/api/drives") where ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip_drives"
        case ("GET", "/api/charges") where ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip_charges"
        case ("GET", _) where path.hasPrefix("/api/ledger/trips/") && path.hasSuffix("/card") && ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip_card"
        case ("GET", _) where path.hasPrefix("/api/ledger/trips/") && ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip"
        case ("PUT", _) where path.hasPrefix("/api/ledger/trips/") && path.hasSuffix("/name") && ProcessInfo.processInfo.arguments.contains("-uitest-whole-trip"): return "whole_trip_name"
        case ("GET", "/api/activity"): return "activity"
        // The Activity map's two lists (empty: the UI test counts how often they are read).
        case ("GET", "/api/drives"): return "drives_list"
        case ("GET", "/api/charges"): return "charges_list"
        // The graphs and the charging places, so a picture run has something drawn.
        case ("GET", "/api/chart-points"): return "chart_points"
        case ("GET", "/api/sleep-activity"): return "sleep_activity"
        case ("GET", "/api/charges/clusters"): return "charge_clusters"
        case ("POST", "/api/maps/valhalla/route"): return "valhalla_route"
        default:
            if method == "GET", path.hasPrefix("/api/vehicles/"), path.hasSuffix("/state") { return "state_full" }
            // The Now screen's own reads, answered only for the now_v2 launch (the other launches keep the unreachable-truck card).
            if ProcessInfo.processInfo.arguments.contains("-uitest-now-v2"), method == "GET" {
                if path.contains("/state/") { return "state" }  // the truck read (not spelled as a path: the contract test reads literals)
                if path.hasPrefix("/api/vehicles/"), path.hasSuffix("/now") { return ProcessInfo.processInfo.arguments.contains("-uitest-refused") ? "now_v1_refused" : "now_v1" }
                if path.hasPrefix("/api/vehicles/"), path.hasSuffix("/cold-range") { return "cold_range" }
            }
            // The stays near where a day's driving runs out, and the two days with a night at one (not spelled as paths: see startLoading).
            if method == "POST", path.hasSuffix("/trips/overnight-candidates") { return "trip_overnight_candidates" }
            if method == "POST", path.hasSuffix("/trips/zones") { return ProcessInfo.processInfo.arguments.contains("-uitest-start-clock") ? "trip_zones" : nil }
            if method == "POST", path.hasSuffix("/trips/plan-multiday") { return "trip_plan_multiday_apart" }
            if method == "GET", path.hasPrefix("/api/drives/rt-leg-"), ProcessInfo.processInfo.arguments.contains("-uitest-round-trip") { return "drive_" + path.dropFirst("/api/drives/".count) }
            // The drive receipt's map needs a trimmed route for the drive.
            if method == "GET", path.hasPrefix("/api/drives/"), path.hasSuffix("/postcard") { return "drive_postcard" }
            // A price set on a charge (the Pricing card's editor): accepted, 204 on the real server.
            if method == "PATCH", path.hasPrefix("/api/charges/"), path.hasSuffix("/pricing") { return "empty_object" }
            // The truck's lease, read and saved.
            if ["GET", "PUT"].contains(method), path.hasPrefix("/api/vehicles/"), path.hasSuffix("/lease") { return ProcessInfo.processInfo.arguments.contains("-uitest-money") ? "lease_terms" : nil }
            // The person's own price book, for the editor's network picker.
            if method == "GET", path == "/api/settings/charging/networks" { return "settings_networks" }
            // One charge's row (not the lists under the same path).
            if method == "GET", path.hasPrefix("/api/charges/"), !path.hasSuffix("/to-confirm"), !path.hasSuffix("/clusters") { return "charge_one" }
            return nil
        }
    }

    /// The graphs' days moved so that the last one is yesterday: the graphs show the last weeks only.
    static func recent(_ data: Data, now: Date = .now) -> Data {
        var text = String(decoding: data, as: UTF8.self)
        let day = ISO8601DateFormatter()
        day.formatOptions = [.withFullDate]
        let found = text.matches(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}/).compactMap { m in day.date(from: String(m.0)).map { (m.range, $0) } }
        guard let last = found.map({ $0.1 }).max() else { return data }
        let shift = (now.addingTimeInterval(-86_400).timeIntervalSince(last) / 86_400).rounded(.down) * 86_400
        for (range, date) in found.reversed() { text.replaceSubrange(range, with: day.string(from: date.addingTimeInterval(shift))) }
        return Data(text.utf8)
    }

    /// The two fixtures that carry the server's own unit, in kilometres: the range at today's temperature and the efficiency page.
    static func metric(_ name: String, _ data: Data) -> Data {
        guard name == "cold_range" || name == "efficiency", var json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return data }
        let k = 1.609344
        func scale(_ d: inout [String: Any], _ keys: [String], digits: Double) {
            for key in keys { if let v = d[key] as? Double { d[key] = (v * k * pow(10, digits)).rounded() / pow(10, digits) } }
        }
        json["units"] = "metric"
        json["distance_unit"] = "km"
        json["efficiency_unit"] = "km/kWh"
        scale(&json, ["range_low", "range_high"], digits: 0)
        scale(&json, ["efficiency_low", "efficiency_high"], digits: 2)
        scale(&json, ["min_bucket_distance"], digits: 0)
        // The server's own metric words for its bands (internal/insights).
        let labels = ["below_0c": "Below 0°C", "0_10c": "0–10°C", "10_20c": "10–20°C", "20_30c": "20–30°C", "30c_up": "30°C and above",
                      "city": "City (under 56 km/h)", "mixed": "Mixed (56–89 km/h)", "highway": "Highway (89–113 km/h)", "fast_highway": "Fast highway (113 km/h and above)"]
        func bucket(_ b: [String: Any]) -> [String: Any] {
            var b = b
            scale(&b, ["distance"], digits: 0)
            scale(&b, ["efficiency"], digits: 2)
            if let key = b["key"] as? String, let label = labels[key] { b["label"] = label }
            return b
        }
        if let total = json["total"] as? [String: Any] { json["total"] = bucket(total) }
        for key in ["by_temperature", "by_speed", "by_drive_mode"] { if let rows = json[key] as? [[String: Any]] { json[key] = rows.map(bucket) } }
        return (try? JSONSerialization.data(withJSONObject: json)) ?? data
    }

    private func data(named name: String) -> Data? {
        for dir in Self.directories {
            if let d = try? Data(contentsOf: dir.appendingPathComponent(name + ".json")) { return d }
        }
        return nil
    }

    /// The one point of the fixture road line (ios/RivoltUITests/Fixtures/valhalla_route.json) that is not a stop, about 20 km off the straight legs between them.
    static let roadOnlyPoint = (lat: 47.5, lon: -121.4)

    /// The corridor-layers answer: the stations of the kinds asked for, from the UI tests' own list, and only for a search along the road line
    /// (a path through `roadOnlyPoint`): a search along the stops alone, the map's line never reaching the layers, finds nothing.
    private func corridorLayers(body: Data?) -> Data? {
        struct Ask: Decodable { var path: [[Double]]; var kinds: [String] }
        guard let all = data(named: "corridor_pois"), let body, let ask = try? JSONDecoder().decode(Ask.self, from: body),
              let json = try? JSONSerialization.jsonObject(with: all) as? [String: Any], let pois = json["pois"] as? [[String: Any]] else { return nil }
        // Within about 1 km (0.01° of latitude, 0.015° of longitude at this latitude).
        let alongRoad = ask.path.contains { $0.count == 2 && abs($0[0] - Self.roadOnlyPoint.lat) < 0.01 && abs($0[1] - Self.roadOnlyPoint.lon) < 0.015 }
        let kept = alongRoad ? pois.filter { poi in ((poi["kinds"] as? [String]) ?? []).contains { ask.kinds.contains($0) } } : []
        return try? JSONSerialization.data(withJSONObject: ["pois": kept, "total": kept.count, "asof": json["asof"] ?? "2026-10-20"])
    }

    /// A charge in progress for the Now card's charging graph (`-uitest-charging`), the same three cases as the web's e2e stub (web/e2e/now-charge-graph.pw.ts),
    /// chosen by RIVOLT_UITEST_CHARGE_CASE: "ac" (11 kW, 90 min), "dc" (a fast charge, 25 min), "slow" (4.8 kW, 30 min). The truck read, `/now` and the
    /// stored samples every 30 s, their times counted back from the launch so the card is live whenever the test runs.
    private func chargingAnswer(path: String) -> Data? {
        let name = ProcessInfo.processInfo.environment["RIVOLT_UITEST_CHARGE_CASE"] ?? "ac"
        let elapsedMin: Double = name == "dc" ? 25 : name == "slow" ? 30 : 90
        let soc: (Double) -> Double = { m in
            name == "dc" ? 15 + 40 * (1 - exp(-m / 20)) : name == "slow" ? 40 + m * 0.09 : 40 + m * 0.136
        }
        let kw: (Double) -> Double = { m in name == "dc" ? 190 * exp(-m / 22) + 40 : name == "slow" ? 4.8 : 11 }
        // RIVOLT_UITEST_CHARGE_NOW (RFC 3339, a little before the real time) places the charge's history against that instant, so the web stub can run at the
        // same one (STUB_NOW) and the two cards show the same clock times; the freshness stamps stay current.
        let live = Self.readAt
        let now = ProcessInfo.processInfo.environment["RIVOLT_UITEST_CHARGE_NOW"].flatMap { ISO8601DateFormatter().date(from: $0) } ?? live
        let iso = ISO8601DateFormatter()
        let started = now.addingTimeInterval(-elapsedMin * 60)
        func rewrite(_ name: String, _ patch: (inout [String: Any]) -> Void) -> Data? {
            guard let raw = data(named: name), var json = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return nil }
            patch(&json)
            return try? JSONSerialization.data(withJSONObject: json)
        }
        // The slow and the 11 kW charges are at the saved home (the fixture state's fix), the fast one is away from it, as in the web's stub.
        if path == "/api/settings/home-location", name != "dc" {
            return try? JSONSerialization.data(withJSONObject: ["set": true, "latitude": 30.2672, "longitude": -97.7431, "label": "Home", "source": "coordinates", "previous_set": false, "address_search": false] as [String: Any])
        }
        if path == "/api/auth/me", let units = ProcessInfo.processInfo.environment["RIVOLT_UITEST_UNITS"] {
            return rewrite("me") { j in
                j["units"] = ["distance_unit": units, "temperature_unit": units == "km" ? "c" : "f", "distance_source": "user", "temperature_source": "follows_distance"]
            }
        }
        if path.contains("/state/") {
            return rewrite("state") { j in
                j["at"] = iso.string(from: live)
                j["location_fix_at"] = iso.string(from: live)
                j["battery_level_pct"] = soc(elapsedMin)
                j["charger_power_kw"] = kw(elapsedMin)
                j["cabin_temp_c"] = 28.6
                j["distance_to_empty"] = 300.0  // the web stub's numbers, so a pair shows only real differences
            }
        }
        if path.hasPrefix("/api/vehicles/"), path.hasSuffix("/now") {
            // The web stub's believable price: kWh added at a home or a public rate.
            let cost = ((soc(elapsedMin) - soc(0)) * 1.35 * (kw(0) >= 50 ? 0.48 : 0.15) * 100).rounded() / 100
            return rewrite("now_v1") { j in
                j["at"] = iso.string(from: live)
                j["location_fix_at"] = iso.string(from: live)
                j["vehicle_state_frame_at"] = iso.string(from: live)
                j["state_since"] = iso.string(from: started)
                j["soc_at_state_start"] = soc(0).rounded()
                j["charge"] = ["started_at": iso.string(from: started), "soc_start": soc(0).rounded(), "peak_kw": 11, "cost": cost, "currency": "USD", "cost_is_estimate": true]
                j["ambient"] = ["temp_c": 12.0, "source": "open-meteo", "as_of": iso.string(from: live)]
            }
        }
        if path == "/api/samples" {
            var rows: [[String: Any]] = []
            var t = started
            while t <= now {
                let m = max(0, t.timeIntervalSince(started) / 60)
                rows.append(["At": iso.string(from: t), "BatteryLevelPct": soc(m), "ChargerPowerKW": kw(m),
                             "pack_temp_avg_c": 21.0 + 14.0 * pow(min(1, m / max(elapsedMin, 1)), 0.7), "pack_temp_min_c": 20.0 + 14.0 * pow(min(1, m / max(elapsedMin, 1)), 0.7), "pack_temp_max_c": 22.0 + 14.0 * pow(min(1, m / max(elapsedMin, 1)), 0.7), "ChargeLimitPct": 80.0])
                t = t.addingTimeInterval(30)
            }
            return try? JSONSerialization.data(withJSONObject: rows)
        }
        return nil
    }

    /// A drive in progress for the Now card's driving graph (`-uitest-driving`), the same three cases and numbers as the web's e2e stub
    /// (web/e2e/now-drive-graph.pw.ts), chosen by RIVOLT_UITEST_DRIVE_CASE: "middle" (22 min, a town drive onto a highway), "stop" (18 min, a stop in the
    /// middle), "fresh" (1 min: nothing to draw yet). RIVOLT_UITEST_DRIVE_DEST=none leaves the truck with no trip. The truck read, `/now`, the live drive,
    /// the destination and the stored samples every 10 s, their times counted back from the launch (or from RIVOLT_UITEST_CHARGE_NOW, as the charge cases).
    private func drivingAnswer(path: String) -> Data? {
        let name = ProcessInfo.processInfo.environment["RIVOLT_UITEST_DRIVE_CASE"] ?? "middle"
        let elapsedMin: Double = name == "stop" ? 18 : name == "fresh" ? 1 : 22
        let mph: (Double) -> Double = { m in
            switch name {
            case "stop": return m < 6 ? 40 : m < 9 ? 0 : 45 + 5 * sin(m)
            case "fresh": return m * 30
            default: return m < 3 ? m * 12 : m < 14 ? 55 + 8 * sin(m / 2) : max(25, 62 - (m - 14) * 4)
            }
        }
        let soc: (Double) -> Double = { m in name == "stop" ? 64 - m * 0.15 : name == "fresh" ? 70 - m * 0.1 : 71 - m * 0.18 }
        let live = Self.readAt
        let now = ProcessInfo.processInfo.environment["RIVOLT_UITEST_CHARGE_NOW"].flatMap { ISO8601DateFormatter().date(from: $0) } ?? live
        let iso = ISO8601DateFormatter()
        let started = now.addingTimeInterval(-elapsedMin * 60)
        func rewrite(_ name: String, _ patch: (inout [String: Any]) -> Void) -> Data? {
            guard let raw = data(named: name), var json = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return nil }
            patch(&json)
            return try? JSONSerialization.data(withJSONObject: json)
        }
        if path == "/api/auth/me", let units = ProcessInfo.processInfo.environment["RIVOLT_UITEST_UNITS"] {
            return rewrite("me") { j in
                j["units"] = ["distance_unit": units, "temperature_unit": units == "km" ? "c" : "f", "distance_source": "user", "temperature_source": "follows_distance"]
            }
        }
        if path.contains("/state/") {
            return rewrite("state") { j in
                j["at"] = iso.string(from: live)
                j["location_fix_at"] = iso.string(from: live)
                j["battery_level_pct"] = soc(elapsedMin)
                j["charger_state"] = "charging_not_charging"
                j["charger_power_kw"] = 0
                j["charger_status"] = "chrgr_sts_not_connected"
                j["gear"] = "D"
                j["power_state"] = "go"
                j["speed_kph"] = mph(elapsedMin) * 1.609344
                j["cabin_temp_c"] = 20.0
                j["distance_to_empty"] = 321.9  // 200 mi, the web stub's figure
                // What only the Live page reads.
                j["latitude"] = 40.2 + elapsedMin * 0.002
                j["longitude"] = -100.3 + elapsedMin * 0.002
                j["pack_temp_avg_c"] = 27.0
                j["drive_mode"] = "everyday"
                j["heading_deg"] = 45.0
                j["altitude_m"] = 240.0
                if ProcessInfo.processInfo.environment["RIVOLT_UITEST_DRIVE_TIRE"] == "low" { j["tire_pressure_rr_bar"] = 2.07 }
            }
        }
        if path.hasPrefix("/api/vehicles/"), path.hasSuffix("/now") {
            return rewrite("now_v1") { j in
                j["at"] = iso.string(from: live)
                j["location_fix_at"] = iso.string(from: live)
                j["vehicle_state_frame_at"] = iso.string(from: live)
                j["state"] = "driving"
                j["state_since"] = iso.string(from: started)
                j["soc_at_state_start"] = soc(0).rounded()
                j["charge"] = nil
                j["ambient"] = ["temp_c": 12.0, "source": "open-meteo", "as_of": iso.string(from: live)]
            }
        }
        // (Not spelled as paths: the contract test reads path literals in the app's source as calls it must find on the server.)
        if path.contains("/live-" + "drive/") {
            return try? JSONSerialization.data(withJSONObject: ["vehicle_id": "veh-fixture", "number": 1, "started_at": iso.string(from: started), "ended_at": iso.string(from: now),
                "elapsed_sec": elapsedMin * 60, "start_soc_pct": soc(0), "end_soc_pct": soc(elapsedMin), "distance_mi": 10, "max_speed_mph": 62, "avg_speed_mph": 40,
                "energy_used_kwh": 2.7, "mi_per_kwh": 3.7, "estimated_cost": 0.41, "estimated_currency": "USD",
                "efficiency": ["mi": ["size": 2, "values": [2.4, 3.1, 3.9, 4.2, 3.6]], "km": ["size": 3, "values": [3.9, 5.0, 6.3, 6.8, 5.8]]]] as [String: Any])
        }
        if path.contains("/live-" + "destination/") {
            if ProcessInfo.processInfo.environment["RIVOLT_UITEST_DRIVE_DEST"] == "none" { return Data() }
            return try? JSONSerialization.data(withJSONObject: ["name": "Test Depot", "lat": 40.3, "lon": -100.45, "eta": iso.string(from: now.addingTimeInterval(1500)), "miles_left": 12.4,
                "route": "_srtkA~lyh~D_cmA~hbE_etB~s`B", "route_precision": 6,
                "next_stop": ["name": "Test Charger", "miles": 6.1], "arrival": ["low_pct": 58, "high_pct": 58]] as [String: Any])
        }
        if path == "/api/samples" {
            var rows: [[String: Any]] = []
            var t = started
            while t <= now {
                let m = max(0, t.timeIntervalSince(started) / 60)
                rows.append(["At": iso.string(from: t), "BatteryLevelPct": soc(m), "SpeedMph": mph(m), "ShiftState": "D", "Lat": 40.2 + m * 0.002, "Lon": -100.3 + m * 0.002, "altitude_m": 220 + 35 * sin(m / 4)])
                t = t.addingTimeInterval(10)
            }
            return try? JSONSerialization.data(withJSONObject: rows)
        }
        return nil
    }

    /// A parked truck for the Now card's parked graph (`-uitest-parked`), the same cases and numbers as the web's e2e stub (web/e2e/parkedSeriesFixture.ts),
    /// chosen by RIVOLT_UITEST_PARKED_CASE: "overnight" (five sleeps, a drive 12 h ago), "charged" (a charge between two sleeps), "asleep" (the truck is
    /// asleep now), "never_slept" (awake and idling all day), "minutes" (parked a few minutes ago: nothing to draw). The fixtures are written at the web
    /// stub's pinned clock; every time in them moves by the same amount so the series ends at the launch.
    private func parkedAnswer(path: String) -> Data? {
        let name = ProcessInfo.processInfo.environment["RIVOLT_UITEST_PARKED_CASE"] ?? "overnight"
        let pinned = Date(timeIntervalSince1970: 1_794_938_400)  // 2026-11-17T18:00:00Z, the stub clock
        // RIVOLT_UITEST_PARKED_NOW (RFC 3339, a little before the real time) places every fixture time against that instant, so the web stub can be
        // run at the same one (STUB_NOW) and the two cards show the same clock times.
        let plain = ISO8601DateFormatter()
        let now = ProcessInfo.processInfo.environment["RIVOLT_UITEST_PARKED_NOW"].flatMap { plain.date(from: $0) } ?? Date()
        let live = Self.readAt  // freshness stamps stay current; only the history is placed against the mark
        let shift = now.timeIntervalSince(pinned)
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        func shifted(_ any: Any) -> Any {
            if let s = any as? String, let d = iso.date(from: s) { return iso.string(from: d.addingTimeInterval(shift)) }
            if let a = any as? [Any] { return a.map(shifted) }
            if let o = any as? [String: Any] { return o.mapValues(shifted) }
            return any
        }
        func fixture(_ file: String) -> [String: Any]? {
            guard let raw = data(named: file), let json = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return nil }
            return shifted(json) as? [String: Any]
        }
        func rewrite(_ file: String, _ patch: (inout [String: Any]) -> Void) -> Data? {
            guard var json = fixture(file) else { return nil }
            patch(&json)
            return try? JSONSerialization.data(withJSONObject: json)
        }
        let isoPlain = ISO8601DateFormatter()
        let series: [String: Any]? = name == "minutes" ? nil : fixture("parked_series_\(name)")
        let points = series?["points"] as? [[String: Any]] ?? []
        let soc = (points.last?["soc"] as? Double) ?? 78
        let parkedSince = (series?["parked_since"] as? String) ?? iso.string(from: now.addingTimeInterval(-0.3 * 3600))
        let asleepNow = name == "asleep"
        if path == "/api/settings/home-location" {
            return try? JSONSerialization.data(withJSONObject: ["set": true, "latitude": 30.2672, "longitude": -97.7431, "label": "Home", "source": "coordinates", "previous_set": false, "address_search": false] as [String: Any])
        }
        if path == "/api/auth/me", let units = ProcessInfo.processInfo.environment["RIVOLT_UITEST_UNITS"] {
            return rewrite("me") { j in
                j["units"] = ["distance_unit": units, "temperature_unit": units == "km" ? "c" : "f", "distance_source": "user", "temperature_source": "follows_distance"]
            }
        }
        if path.contains("/parked-series") {
            return name == "gone" ? nil : series.flatMap { try? JSONSerialization.data(withJSONObject: $0) } ?? (try? JSONSerialization.data(withJSONObject: [
                "version": 1, "from": iso.string(from: now.addingTimeInterval(-86_400)), "to": iso.string(from: now), "parked_since": parkedSince, "parked": true,
                "points": [], "sleeps": [], "wakes": []] as [String: Any]))
        }
        if path.contains("/state/") {
            return rewrite("state") { j in
                j["at"] = isoPlain.string(from: live)
                j["location_fix_at"] = isoPlain.string(from: live)
                j["battery_level_pct"] = soc
                j["charger_state"] = "charging_complete"
                j["charger_power_kw"] = 0
                j["charger_status"] = "chrgr_sts_not_connected"
                j["power_state"] = asleepNow ? "sleep" : "ready"
                j["cabin_temp_c"] = 21.0
                j["distance_to_empty"] = 299.5  // 186 mi, the web stub's figure
            }
        }
        if path.hasPrefix("/api/vehicles/"), path.hasSuffix("/now") {
            let figures = series?["figures"] as? [String: Any]
            let sleeps = series?["sleeps"] as? [[String: Any]] ?? []
            return rewrite("now_v1") { j in
                j["at"] = isoPlain.string(from: live)
                j["location_fix_at"] = isoPlain.string(from: live)
                j["vehicle_state_frame_at"] = isoPlain.string(from: live)
                j["state"] = asleepNow ? "asleep" : "parked"
                j["asleep"] = asleepNow
                j["state_since"] = asleepNow ? (sleeps.last?["from"] ?? parkedSince) : parkedSince
                j["soc_at_state_start"] = soc
                j["charge"] = nil
                if asleepNow, let from = sleeps.last?["from"] { j["asleep_since"] = from }
                if let today = figures?["asleep_today_s"] { j["asleep_today_s"] = today }
                j["ambient"] = ["temp_c": 12.0, "source": "open-meteo", "as_of": isoPlain.string(from: live)]
            }
        }
        return nil
    }

    /// With RIVOLT_UITEST_PLAN_PHASE=paused: a link was turned off, so the list leaves it out.
    nonisolated(unsafe) static var sharesTurnedOff = false
    /// The own road trip as it was last sent.
    nonisolated(unsafe) static var ownTrip: [String: Any]?
    /// The saved trips as they were last saved (`-uitest-saved-stops`).
    nonisolated(unsafe) static var savedTrips: [[String: Any]]?

    /// The first path segments under /api that the server's paused gate answers 402 (internal/api/paused_gate.go, pausedGatedSegments).
    static let pausedGated: Set<String> = ["activity", "charge-split", "charges", "chart-points", "drives", "insights", "ledger", "live-destination", "live-drive",
                                           "live-session", "milestones", "r2-arrival", "samples", "first-screen", "sleep-activity", "state", "statement-email",
                                           "trips", "vehicles", "weekly-recap", "year-in-rivolt"]

    /// With RIVOLT_UITEST_PLAN_PHASE: `me` in that phase, its dates placed against the launch so the banners show, and for "paused" the 402s and the
    /// live trip links. nil: the usual fixtures answer.
    private func planPhaseAnswer(_ phase: String, method: String, url: URL) -> (Int, Data?)? {
        let c = Array(url.pathComponents.dropFirst())
        // A paused account that has subscribed (the test created RIVOLT_UITEST_BOUGHT_PRO_FILE): Pro, and the usual fixtures answer the rest.
        if phase == "paused", Self.boughtPro {
            return method == "GET" && url.path == "/api/auth/me" ? (200, data(named: "me_plan_subscriber")) : nil
        }
        if method == "GET", url.path == "/api/auth/me" {
            let file = phase == "grace_founding" ? "me_plan_phase_grace_founding" : "me_plan_phase_\(phase)"
            guard let raw = data(named: file), var j = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return nil }
            let iso = ISO8601DateFormatter()
            let day: (Date) -> String = { d in String(iso.string(from: d).prefix(10)) }
            if phase == "trial" {
                let end = Date().addingTimeInterval(5 * 86_400)
                j["plan_trial_ends"] = iso.string(from: end); j["plan_period_end"] = iso.string(from: end)
                j["plan_trial_ends_date"] = day(end); j["plan_period_end_date"] = day(end)
            } else if phase.hasPrefix("grace") {
                let end = Date().addingTimeInterval(4 * 86_400)
                j["plan_trial_grace_ends"] = iso.string(from: end); j["plan_period_end"] = iso.string(from: end); j["plan_period_end_date"] = day(end)
            }
            return (200, try? JSONSerialization.data(withJSONObject: j))
        }
        guard phase == "paused", c.first == "api", c.count > 1 else { return nil }
        if c[1] == "trips", c.count > 2, c[2] == "shares" {
            // Turning a link off: 204, and the list read after it no longer has it (or a 500 with RIVOLT_UITEST_SHARE_OFF_FAILS, for the web fallback).
            if method == "DELETE", c.count == 4 {
                if ProcessInfo.processInfo.environment["RIVOLT_UITEST_SHARE_OFF_FAILS"] != nil { return (500, Data(#"{"error":"internal error"}"#.utf8)) }
                Self.sharesTurnedOff = true
                return (204, Data())
            }
            if method == "GET", c.count == 3 { return (200, data(named: Self.sharesTurnedOff ? "trip_shares_live_after_off" : "trip_shares_live")) }
        }
        if method != "DELETE", Self.pausedGated.contains(c[1]) { return (402, data(named: "err_pro_required_paused")) }
        return nil
    }

    /// The sign-in that confirms an action, and the actions: refused with no proof, as the server does. A nil status is a dropped connection.
    /// (By path components, not spelled as a path: see startLoading.)
    private func stepUpAnswer(method: String, url: URL) -> (Int?, Data)? {
        let c = Array(url.pathComponents.suffix(2))
        if method == "POST", c == ["app", "stepup"] { return (200, Data(#"{"start_url":"/start"}"#.utf8)) }
        if let r = passkeysAndDevices(method, c) { return r }
        if let r = messageSettings(method, c) { return r }
        if method == "DELETE", c.first == "saved" { return (204, Data()) }
        if method == "GET", c.last == "next-stop" { return (200, Data(#"{"on":false,"stops":1}"#.utf8)) }
        if method == "PUT", c.last == "next-stop" { return (200, Data(#"{"on":true,"stops":1}"#.utf8)) }
        if ProcessInfo.processInfo.arguments.contains("-uitest-saved-stops"), let r = savedStopsAnswer(method, c) { return r }
        if ProcessInfo.processInfo.arguments.contains("-uitest-own-trips"), let r = ownTripsAnswer(method, url) { return r }
        // An account with a truck has its Rivian connected.
        if method == "GET", c == ["settings", "rivian"], ProcessInfo.processInfo.environment[UITestLaunch.noTruckVariable] == nil {
            // Settings' first card: a connected Rivian account with months left on its sign-in.
            if ProcessInfo.processInfo.arguments.contains("-uitest-settings-identity"), let connected = data(named: "settings_rivian_connected") { return (200, connected) }
            return (200, Data((Self.rivianDisconnected ? #"{"enabled":true,"authenticated":false}"#
                                                       : #"{"enabled":true,"authenticated":true,"email":"sample@example.com"}"#).utf8))
        }
        if c.first == "rivian", method == "POST", let r = rivianAnswer(c[1]) { return r }
        if Self.rivianSignedIn, method == "GET", ProcessInfo.processInfo.environment[UITestLaunch.noTruckVariable] != nil {
            if c == ["api", "vehicles"], let truck = data(named: "vehicles") { return (200, truck) }
            if c == ["vehicles", "discovery"] { return (200, Data(#"{"state":"found"}"#.utf8)) }
        }
        if method == "GET", c == ["data", "oldest"] { return (200, Data(#"{"oldest":null}"#.utf8)) }
        let answer: Data
        switch (method, c) {
        case ("POST", ["app", "export"]): answer = Data([0x50, 0x4B, 5, 6] + [UInt8](repeating: 0, count: 18)) // a zip with nothing in it
        case ("POST", ["data", "delete-range"]): answer = Data(#"{"drives":12,"charges":1,"samples":3400}"#.utf8)
        case ("DELETE", ["data", "account"]): answer = Data()
        default: return nil
        }
        guard request.value(forHTTPHeaderField: StepUpProof.header) != nil else { return (403, Data(#"{"error":"step_up_required"}"#.utf8)) }
        if ProcessInfo.processInfo.environment[UITestLaunch.stepUpVariable] == "noanswer" { return (nil, Data()) }
        return (answer.isEmpty ? 204 : 200, answer)
    }

    /// Saved trips that keep what is saved (`-uitest-saved-stops`); the first one goes past a diner. With `-uitest-slow` a save and a night take a while,
    /// and the long one, which avoids tolls, goes past it too. A test that has to do something while a save runs names a file in
    /// RIVOLT_UITEST_HOLD_SAVE: the save is answered once the test has made it, however slow the machine.
    private func savedStopsAnswer(_ method: String, _ c: [String]) -> (Int?, Data)? {
        func said(_ o: Any) -> (Int?, Data) { (200, (try? JSONSerialization.data(withJSONObject: o)) ?? Data()) }
        let slow = ProcessInfo.processInfo.arguments.contains("-uitest-slow")
        if method == "PUT", let release = ProcessInfo.processInfo.environment["RIVOLT_UITEST_HOLD_SAVE"] {
            let end = Date().addingTimeInterval(90)
            while !FileManager.default.fileExists(atPath: release), Date() < end { Thread.sleep(forTimeInterval: 0.1) }
        } else if slow, method == "PUT" || c == ["trips", "plan-multiday"] {
            Thread.sleep(forTimeInterval: 8)
        }
        if method == "POST", c == ["trips", "plan"] { return data(named: "trip_plan").map { (200, $0) } }
        if Self.savedTrips == nil, var list = data(named: "trip_saved_list").flatMap({ try? JSONSerialization.jsonObject(with: $0) as? [[String: Any]] }) {
            var inputs = list[0]["inputs"] as? [String: Any] ?? [:]
            inputs["extra_stops"] = [["lat": 47.3, "lon": -120.0, "label": "Example Diner"] as [String: Any]]
            list[0]["inputs"] = inputs
            if let i = list.firstIndex(where: { $0["name"] as? String == "Long way to Spokane" }) {
                var long = slow ? inputs : list[i]["inputs"] as? [String: Any] ?? [:]
                long["route_preferences"] = ["avoid_tolls": true]
                list[i]["inputs"] = long
            }
            Self.savedTrips = list
        }
        guard var list = Self.savedTrips else { return nil }
        if method == "GET", c == ["trips", "saved"] { return said(list) }
        guard method == "PUT", c.first == "saved", let i = list.firstIndex(where: { $0["id"] as? String == c[1] }),
              let sent = (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: Any] else { return nil }
        list[i].merge(sent) { _, new in new }
        Self.savedTrips = list
        return said(list[i])
    }

    /// Own road trips (`-uitest-own-trips`): one can be made, changed and deleted, and the trip of the same drives is listed only while there is none.
    private func ownTripsAnswer(_ method: String, _ url: URL) -> (Int?, Data)? {
        let c = Array(url.pathComponents.dropFirst(2)), id = "own_00000000-0000-4000-8000-0000000000b1"
        func json(_ name: String) -> [String: Any]? { data(named: name).flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } }
        func said(_ status: Int, _ o: [String: Any]) -> (Int?, Data) { (status, (try? JSONSerialization.data(withJSONObject: o)) ?? Data()) }
        if method == "GET", c == ["config"] { return said(200, ["features": ["design_preview": ["whole_trip", "own_trips"]]]) }
        guard c.first == "ledger", c.count > 1 else { return nil }
        if method == "GET", c == ["ledger", "activities"], let rows = json("trip_activities")?["activities"] as? [[String: Any]] {
            // Only the days asked for, as the server.
            let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func day(_ n: String) -> String { q.first { $0.name == n }?.value ?? "" }
            return said(200, ["activities": rows.filter { let d = $0["date"] as? String ?? ""; return d >= day("from") && d <= day("to") }])
        }
        guard c[1] == "trips" else { return nil }
        /// The trip's own fields as the person's version of it.
        func mine(_ t: Any?) -> [String: Any]? {
            guard var t = t as? [String: Any], let own = Self.ownTrip else { return nil }
            (t["trip_id"], t["own"], t["name"]) = (id, true, own["title"])
            (t["drive_ids"], t["charge_ids"]) = (own["drive_ids"], own["charge_ids"])
            return t
        }
        switch (method, c.count) {
        case ("POST", 2), ("PUT", 3):
            guard let sent = (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: Any], !(sent["drive_ids"] as? [String] ?? []).isEmpty,
                  method == "POST" || c[2] == id else { return said(400, ["error": "pick at least one drive"]) }
            Self.ownTrip = sent
            return said(method == "POST" ? 201 : 200, ["trip_id": id])
        case ("DELETE", 3):
            guard Self.ownTrip != nil, c[2] == id else { return said(404, [:]) }
            Self.ownTrip = nil
            return (204, Data())
        case ("GET", 2):
            guard var list = json("road_trips"), var trips = list["trips"] as? [Any], let t = mine(trips.first) else { return nil }
            trips[0] = t
            list["trips"] = trips
            return said(200, list)
        case ("GET", 3) where c[2] == id:
            guard var page = json("whole_trip"), let t = mine(page["trip"]) else { return said(404, [:]) }
            page["trip"] = t
            page["own"] = ["missing_drives": 0, "missing_charges": 0, "gaps": false]
            return said(200, page)
        default: return nil
        }
    }

    /// The account's passkeys and devices as the server keeps them: a removed one is gone from the next list. The account password is "sample".
    private func passkeysAndDevices(_ method: String, _ c: [String]) -> (Int?, Data)? {
        func said(_ status: Int, _ json: String) -> (Int?, Data) { (status, Data(json.utf8)) }
        func entry(_ id: String) -> String { #"{"id":"\#(id)","label":"\#(Self.passkeyNames[id] ?? id)","created_at":"2026-10-28T16:00:00Z","last_used_at":null,"synced":true}"# }
        let proven = request.value(forHTTPHeaderField: StepUpProof.header) != nil
        switch (method, c) {
        case ("GET", ["auth", "passkeys"]): return said(200, #"{"passkeys":[\#(Self.passkeys.map(entry).joined(separator: ","))],"max":10}"#)
        case ("POST", ["register", "begin"]):
            let sent = (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: String]
            guard sent?["password"] == "sample" else { return said(403, #"{"error":"password_incorrect"}"#) }
            return said(200, #"{"ceremony_id":"c1","options":{"publicKey":{"challenge":"AQID","rp":{"id":"uitest.invalid","name":"Rivolt"},"user":{"id":"AQID","name":"sample@example.com","displayName":"Sample"}}}}"#)
        case ("POST", ["register", "finish"]):
            Self.passkeys.append("k2")
            return said(200, #"{"passkey":\#(entry("k2"))}"#)
        case ("PATCH", let c) where c.first == "passkeys":
            let sent = (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: String]
            Self.passkeyNames[c[1]] = sent?["label"]
            return said(200, #"{"ok":true}"#)
        case ("DELETE", let c) where c.first == "passkeys":
            guard proven else { return said(403, #"{"error":"step_up_required"}"#) }
            Self.passkeys.removeAll { $0 == c[1] }
            return said(204, "")
        case ("GET", ["auth", "sessions"]):
            let mine = #"{"id":"s1","kind":"app","device_label":"Example iPhone","current":true}"#
            return said(200, #"{"sessions":[\#(Self.othersSignedOut ? mine : mine + #",{"id":"s2","kind":"web","device_label":"Example browser","current":false}"#)]}"#)
        case ("POST", ["sessions", "revoke-others"]):
            guard proven else { return said(403, #"{"error":"step_up_required"}"#) }
            Self.othersSignedOut = true
            return said(200, #"{"revoked":1}"#)
        default: return nil
        }
    }

    /// The recaps, the R2 month and the settings that are one switch.
    private func messageSettings(_ method: String, _ c: [String]) -> (Int?, Data)? {
        guard c.first == "settings", ["GET", "PUT"].contains(method) else { return nil }
        let sent = method == "PUT" ? (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: Any] ?? [:] : [:]
        if c[1] == "engagement" {
            Self.engagement.merge(sent) { $1 }
            return (200, (try? JSONSerialization.data(withJSONObject: Self.engagement)) ?? Data())
        }
        if c[1] == "rivian-receipts" {
            if let on = sent["opt_in"] as? Bool {
                if !on, request.value(forHTTPHeaderField: StepUpProof.header) == nil { return (403, Data(#"{"error":"step_up_required"}"#.utf8)) }
                let was = Self.receiptsOn
                Self.receiptsOn = on
                // Off, and then the delete's answer is lost; asked again, it answers.
                if was, !on, ProcessInfo.processInfo.environment[UITestLaunch.stepUpVariable] == "noanswer" { return (nil, Data()) }
            }
            return (200, Data(#"{"opt_in":\#(Self.receiptsOn),"available":true}"#.utf8))
        }
        guard let now = Self.switches[c[1]] else { return nil }
        let on = sent["enabled"] as? Bool ?? now
        Self.switches[c[1]] = on
        return (200, Data(#"{"enabled":\#(on)}"#.utf8))
    }

    /// Rivian's sign-in: "sample@example.com" gets a code (123456, one vehicle); any other account is another one, which needs the confirmation first
    /// and has no code. The password is "sample".
    private func rivianAnswer(_ leg: String) -> (Int?, Data)? {
        func said(_ status: Int, _ json: String) -> (Int?, Data) { (status, Data(json.utf8)) }
        let sent = (try? JSONSerialization.jsonObject(with: sentBody() ?? Data())) as? [String: String] ?? [:]
        switch leg {
        case "logout":
            guard request.value(forHTTPHeaderField: StepUpProof.header) != nil else { return said(403, #"{"error":"step_up_required"}"#) }
            Self.rivianDisconnected = true
            if ProcessInfo.processInfo.environment[UITestLaunch.stepUpVariable] == "noanswer" { return (nil, Data()) }
            return said(200, #"{"authenticated":false}"#)
        case "login":
            let own = sent["email"] == "sample@example.com"
            if !own, request.value(forHTTPHeaderField: StepUpProof.header) == nil { return said(403, #"{"error":"step_up_required"}"#) }
            if sent["password"] != "sample" { return said(401, #"{"error":"no","class":"user_action"}"#) }
            if own { return said(200, #"{"authenticated":false,"mfa_pending":true}"#) }
        case "mfa":
            if sent["otp"] != "123456" { return said(401, #"{"error":"no","class":"user_action"}"#) }
        default: return nil
        }
        Self.rivianSignedIn = true
        return said(200, #"{"authenticated":true,"email":"\#(sent["email"] ?? "sample@example.com")","vehicle_count":1}"#)
    }

    private func sentBody() -> Data? {
        if let body = request.httpBody { return body }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open(); defer { stream.close() }
        var buf = [UInt8](repeating: 0, count: 65536), out = Data()
        while stream.hasBytesAvailable { let n = stream.read(&buf, maxLength: buf.count); if n <= 0 { break }; out.append(buf, count: n) }
        return out
    }

    override func startLoading() {
        guard let url = request.url else { return }
        let method = request.httpMethod ?? "GET"
        // Once the test creates this file the graphs' reads never answer, so what is on screen is what the app kept.
        if let hold = ProcessInfo.processInfo.environment["RIVOLT_UITEST_HOLD_GRAPHS_FILE"], FileManager.default.fileExists(atPath: hold),
           url.path.contains("parked-series") || url.lastPathComponent == "samples" { return }
        var answer: Data?
        var failed: Int?
        var retryAfter: String?
        // (Not spelled as a path: the contract test reads path literals in the app's source as calls it must find on the server.)
        if method == "POST", url.lastPathComponent == "corridor-layers" {
            answer = corridorLayers(body: sentBody())
        } else if let (status, body) = stepUpAnswer(method: method, url: url) {
            guard let status else { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
            failed = status
            answer = body
        } else if ProcessInfo.processInfo.environment[UITestLaunch.termsVariable] != nil, method == "POST", url.lastPathComponent == "accept", url.deletingLastPathComponent().lastPathComponent == "terms" {
            Self.termsAccepted = true
            answer = Data(#"{"ok":true,"terms":{"current":"2026-10-23","accepted":"2026-10-23","accepted_at":"2026-12-11T12:00:00Z","required":false}}"#.utf8)
        } else if let terms = ProcessInfo.processInfo.environment[UITestLaunch.termsVariable], !Self.termsAccepted, method == "GET", url.path == "/api/auth/me" {
            let before = terms == "updated" ? #""2026-10-17""# : "null"
            answer = Data(#"{"authenticated":true,"user_id":"00000000-0000-4000-8000-000000000001","username":"sample-owner","role":"user","terms":{"current":"2026-10-23","accepted":\#(before),"accepted_at":null,"required":true}}"#.utf8)
        } else if ProcessInfo.processInfo.environment[UITestLaunch.termsVariable] != nil, !Self.termsAccepted, Self.termsGated(url) {
            failed = 403
            answer = Data(#"{"error":"terms_required","current":"2026-10-23"}"#.utf8)
        } else if let phase = ProcessInfo.processInfo.environment[UITestLaunch.planPhaseVariable], let (status, body) = planPhaseAnswer(phase, method: method, url: url) {
            failed = status == 200 ? nil : status
            answer = body
        } else if ProcessInfo.processInfo.environment[UITestLaunch.billingVariable] != nil, method == "GET", url.path == "/api/auth/me" {
            answer = data(named: "me_plan_free")
        } else if let state = ProcessInfo.processInfo.environment[UITestLaunch.noTruckVariable], method == "GET", url.path == "/api/vehicles" || url.lastPathComponent == "discovery" {
            let shown = Self.refreshed && ProcessInfo.processInfo.environment[UITestLaunch.refreshLimitedVariable] != nil ? "looking" : state
            answer = Data((url.lastPathComponent == "discovery" ? #"{"state":"\#(shown)"}"# : "[]").utf8)
        } else if ProcessInfo.processInfo.environment[UITestLaunch.refreshUnheldVariable] != nil, method == "POST", url.lastPathComponent == "refresh-vehicles" {
            failed = 503
            retryAfter = "1"
            answer = Data(#"{"error":"unavailable"}"#.utf8)
        } else if ProcessInfo.processInfo.environment[UITestLaunch.refreshLimitedVariable] != nil, method == "POST", url.lastPathComponent == "refresh-vehicles" {
            Self.refreshed = true
            failed = 429
            retryAfter = "600"
            answer = Data(#"{"error":"too many checks"}"#.utf8)
        } else if ProcessInfo.processInfo.environment[UITestLaunch.stateFailsVariable] != nil, method == "GET", url.path.hasPrefix("/api/vehicles/"), url.path.hasSuffix("/state") {
            failed = 503
            answer = Data(#"{"error":"upstream unavailable","class":"transient"}"#.utf8)
        } else if ProcessInfo.processInfo.arguments.contains("-uitest-charging"), method == "GET", let live = chargingAnswer(path: url.path) {
            answer = live
        } else if ProcessInfo.processInfo.arguments.contains("-uitest-driving"), method == "GET", let live = drivingAnswer(path: url.path) {
            answer = live
        } else if ProcessInfo.processInfo.arguments.contains("-uitest-parked"), method == "GET", let live = parkedAnswer(path: url.path) {
            answer = live
        } else if let name = Self.file(method: method, path: url.path) {
            answer = data(named: name)
            if name == "chart_points" || name == "sleep_activity", let dated = answer { answer = Self.recent(dated) }
            // Like the server, answer in the units asked for.
            if url.query?.contains("units=metric") == true, let asked = answer { answer = Self.metric(name, asked) }
        }
        let status = failed ?? (answer == nil ? 404 : 200)
        // An optional trace (RIVOLT_UITEST_TRACE=<file>): every request and how it was answered, for whoever reads a failure.
        if let path = ProcessInfo.processInfo.environment["RIVOLT_UITEST_TRACE"], let line = "\(status) \(method) \(url.path)\n".data(using: .utf8) {
            let log = URL(fileURLWithPath: path)
            if let h = try? FileHandle(forWritingTo: log) { h.seekToEndOfFile(); h.write(line); h.closeFile() } else { try? line.write(to: log) }
        }
        let payload = answer ?? Data(#"{"error":"not in the UI test fixtures"}"#.utf8)
        var headers = ["Content-Type": "application/json"]
        headers["Retry-After"] = retryAfter
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: payload)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

/// The purchase of `-uitest-fake-purchase`: no StoreKit, the "purchase" creates the file the fixtures read as "bought Pro".
struct UITestFakePurchasing: ProPurchasing {
    func purchase(yearly: Bool) async throws {
        if let path = ProcessInfo.processInfo.environment["RIVOLT_UITEST_BOUGHT_PRO_FILE"] { FileManager.default.createFile(atPath: path, contents: Data()) }
    }
    func restore() async throws { try await purchase(yearly: true) }
}
#endif
