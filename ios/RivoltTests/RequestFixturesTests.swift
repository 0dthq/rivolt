import XCTest
@testable import Rivolt

/// The JSON the app sends, written down: one file per kind of request in ios/RivoltTests/RequestFixtures/, produced by the encoder the app really uses
/// (JSON.requestEncoder), and a test that the checked-in file equals what the encoder gives now. The server's tests read the same files, so an older build's
/// requests are still accepted after a server change, and a change to what the app sends shows up in a diff.
///
/// A change on purpose: `RECORD_REQUEST_FIXTURES=1` (as TEST_RUNNER_RECORD_REQUEST_FIXTURES for xcodebuild) rewrites the files, and the diff is the review.
final class RequestFixturesTests: XCTestCase {
    private func samples() throws -> [(name: String, body: any Encodable)] {
        let place = TripPoint(lat: 47.6205, lon: -122.3493, label: "Example Origin", entityId: nil)
        let end = TripPoint(lat: 47.6588, lon: -117.426, label: "Example Destination", entityId: nil)
        let saved = SavedTripBody(
            name: "Example trip",
            inputs: .object(["origin": .object(["label": .string("Example Origin"), "lat": .number(47.6205), "lon": .number(-122.3493)]),
                             "destination": .object(["label": .string("Example Destination"), "lat": .number(47.6588), "lon": .number(-117.426)]),
                             "pack_kwh": .number(135), "starting_soc": .number(88)]),
            plan: .object(["Status": .string("SUCCESS")]))
        return [
            ("trip_plan_request", TripPlanRequest(vehicleId: "veh-example", startingSoc: 88, originBearing: 90, departAt: "2027-01-12T15:00:00Z",
                waypoints: [TripPlanWaypoint(latitude: 47.6205, longitude: -122.3493, waypointType: "origin", entityId: nil),
                            TripPlanWaypoint(latitude: 47.6588, longitude: -117.426, waypointType: "destination", entityId: nil)],
                targetArrivalSocPercent: 10, driveMode: "EVERYDAY", hasAdapter: true, packKwh: 135)),
            ("trip_multiday_request", TripMultidayRequest(vehicleId: "veh-example", startingSoc: 88, packKwh: 135, startAt: "2027-01-12T15:00:00Z", tz: "America/Los_Angeles",
                targetArrivalSocPercent: 10, origin: place,
                days: [TripDayRequest(vias: nil, end: end, targetArrivalSocPct: 20, overnight: .init(l2Kw: 7, until: "08:00", maxSocPct: 90, name: "Example Inn"))],
                maxOvernightSocPct: 90)),
            ("trip_plan_request_local", TripPlanRequest(departAt: "2027-01-12T15:00:00Z", departLocal: "2027-01-12T08:00",
                waypoints: [TripPlanWaypoint(latitude: 40, longitude: -105, waypointType: "origin", entityId: nil),
                            TripPlanWaypoint(latitude: 41, longitude: -88, waypointType: "destination", entityId: nil)])),
            ("trip_multiday_request_local", TripMultidayRequest(startAt: "2027-01-12T15:00:00Z", startLocal: "2027-01-12T08:00", tz: "America/Chicago", origin: place,
                days: [TripDayRequest(end: end)])),
            ("trip_plan_request_settings", TripPlanRequest(
                waypoints: [TripPlanWaypoint(latitude: 40, longitude: -105, waypointType: "origin", entityId: nil),
                            TripPlanWaypoint(latitude: 41, longitude: -88, waypointType: "destination", entityId: nil)],
                driveMode: "DISTANCE", hasAdapter: false, routePreferences: RoutePreferences(avoidTolls: true, avoidFerries: false, avoidHighways: true))),
            ("trip_multiday_request_settings", TripMultidayRequest(startAt: "2027-01-12T15:00:00Z", tz: "America/Chicago", driveMode: "DISTANCE", hasAdapter: false,
                routePreferences: RoutePreferences(avoidTolls: true, avoidFerries: false, avoidHighways: true), origin: place,
                days: [TripDayRequest(end: end, overnight: .init(l2Kw: 7.2, until: "06:30", maxSocPct: 95, name: "Example Camp", hookup: "nema_14_50"))])),
            ("saved_trip_body_advice", SavedTripBody(name: "Example trip", inputs: .object([:]), plan: .object([:]), advice: .object(["summary": .string("Example")]))),
            ("trip_zones_request", TripZonesRequest(points: [TripPoint(lat: 40, lon: -105)])),
            ("send_trip", SendTripBody(sendId: "00000000-0000-4000-8000-0000000000a1", stops: [
                .init(name: "Example Origin", address: "Example Origin, 1 Example St", lat: 40, lon: -105), .init(name: "Example Charger", placeId: "example-charger", lat: 40.5, lon: -100),
                .init(name: "Example Destination", lat: 41, lon: -95)], arrivalPercent: 20, avoidAdapterRequired: true,
                routePreferences: RoutePreferences(avoidTolls: true, avoidFerries: false, avoidHighways: false))),
            ("trip_receipt", TripReceiptRequest(sketch: true, metric: false, exact: true)),
            ("saved_trip_body", saved),
            ("charging_rates_patch", ChargingRatesPatch(homePricePerKwh: 0.15, homeCurrency: "USD", gasPricePerGallon: nil, comparisonMpg: nil)),
            ("offpeak_put", OffpeakPut(tz: "America/Los_Angeles", windows: [OffpeakWindow(days: "all", start: "21:00", end: "06:00", rate: 0.09, label: nil)])),
            ("lease_put", LeaseTerms(startDate: "2025-06-01", endDate: "2028-06-01", startOdometerMi: 12, allowedMilesTotal: 36000, overagePerMile: 0.25, currency: "USD")),
            ("statement_email_put", StatementEmailBody(enabled: true, timezone: "America/Los_Angeles")),
            ("plug_reminder_put", PlugReminderBody(plugThresholdPct: 45, plugRemindAt: "19:30", timezone: "America/Los_Angeles")),
            ("plug_reminder_zone", PlugReminderBody(timezone: "America/Los_Angeles")),
            ("recap_weekly", RecapBody(weeklyRecap: true, timezone: "America/Los_Angeles")),
            ("recap_trip", RecapBody(tripRecap: false, timezone: "America/Los_Angeles")),
            ("r2_month", R2MonthBody(month: "2027-03", timezone: "America/Los_Angeles")),
            ("r2_month_delete", R2MonthBody(month: nil, timezone: "America/Los_Angeles")),
            ("receipts_put", ReceiptsBody(optIn: true)),
            ("trip_name", TripNameBody(name: "North loop")),
            ("passkey_label", PasskeyLabelBody(label: "Work phone")),
            ("apply_rate", ApplyRateBody(networkSlug: "example-network")),
            ("stepup_begin", APIClient.StepUpBody(purpose: StepUpAction.export.rawValue, codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")),
            ("stepup_begin_rivian", APIClient.StepUpBody(purpose: StepUpAction.replaceRivian.rawValue, codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
                                                         email: "driver@example.com")),
            ("rivian_login", APIClient.RivianLoginBody(email: "driver@example.com", password: "example-password")),
            ("rivian_code", APIClient.RivianCodeBody(otp: "000000")),
            ("passkey_begin", APIClient.PasskeyPasswordBody(password: "example-password")),
            ("passkey_finish", APIClient.PasskeyFinishBody(ceremonyId: "00000000-0000-4000-8000-0000000000c1", label: "Example iPhone",
                                                           credential: SystemPasskeyCreator.credential(id: Data([1, 2, 3]), clientData: Data([4, 5, 6]), attestation: Data([7, 8, 9])))),
            ("app_export", APIClient.ExportBody(format: ExportFormat.zip.rawValue)),
            ("delete_range", APIClient.DeleteRangeBody(before: "2026-07", confirm: true)),
            ("app_token_body", APIClient.AppTokenBody(code: "example-code", codeVerifier: "example-verifier", deviceName: "Example phone")),
            ("corridor_layers_plain", CorridorLayersRequest(path: [[47.6205, -122.3493], [47.6588, -117.426]], kinds: ["dcfc", "hotels"], limit: nil)),
            ("corridor_layers_settings", CorridorLayersRequest(path: [[47.6205, -122.3493], [47.6588, -117.426]], kinds: ["dcfc", "hotels"], limit: nil,
                                                               preset: "wide", startExcludeMi: 25, minFastKw: 150)),
            ("planner_prefs_old", PlannerPrefs(driveMode: "EVERYDAY", hasAdapter: true)),
            ("planner_prefs_full", PlannerPrefs(driveMode: "EVERYDAY", hasAdapter: true, corridor: "normal", startExcludeMi: 0, minFastKw: 0,
                                                layersOn: ["dcfc", "hotels"], preferredOnly: false, weatherOn: true, radarOn: false)),
        ]
    }

    private func encoded(_ body: any Encodable) throws -> String {
        let enc = JSON.requestEncoder()
        enc.outputFormatting = [.sortedKeys, .prettyPrinted]
        return String(data: try enc.encode(AnyEncodableBody(body)), encoding: .utf8)! + "\n"
    }

    /// Where the checked-in files are, from this file's place on the disk (for recording).
    private var sourceDirectory: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("RequestFixtures")
    }

    func testTheCheckedInRequestsAreWhatTheAppSends() throws {
        let record = ProcessInfo.processInfo.environment["RECORD_REQUEST_FIXTURES"] != nil
        for (name, body) in try samples() {
            let json = try encoded(body)
            if record {
                try FileManager.default.createDirectory(at: sourceDirectory, withIntermediateDirectories: true)
                try json.write(to: sourceDirectory.appendingPathComponent(name + ".json"), atomically: true, encoding: .utf8)
                continue
            }
            let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json"), "RequestFixtures/\(name).json is not checked in: run with RECORD_REQUEST_FIXTURES=1")
            XCTAssertEqual(try String(contentsOf: url, encoding: .utf8), json, "\(name): what the app sends changed. If on purpose, record it (RECORD_REQUEST_FIXTURES=1) and review the diff, and check the server still accepts it.")
        }
    }

    func testEveryCheckedInRequestHasASample() throws {
        let names = Set(try samples().map(\.name))
        let dir = sourceDirectory
        let files = (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? []
        for f in files where f.hasSuffix(".json") {
            XCTAssertTrue(names.contains(String(f.dropLast(5))), "\(f) is checked in but no test encodes it: it would rot")
        }
    }
}

/// Lets any request body be encoded by the app's own encoder.
private struct AnyEncodableBody: Encodable {
    let wrapped: any Encodable
    init(_ wrapped: any Encodable) { self.wrapped = wrapped }
    func encode(to encoder: Encoder) throws { try wrapped.encode(to: encoder) }
}
