import XCTest
@testable import Rivolt

private func chicago() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "America/Los_Angeles")!
    c.locale = Locale(identifier: "en_US")
    return c
}

/// What was asked of the server, in order.
private final class Asked: DriveShareSource, @unchecked Sendable {
    var calls: [String] = []
    var answer: Result<DrivePostcard, Error>
    init(_ answer: Result<DrivePostcard, Error>) { self.answer = answer }
    func drivePostcard(id: String, places: Bool) async throws -> DrivePostcard {
        calls.append("postcard \(id) places=\(places)")
        return try answer.get()
    }
    func drivePostcardLegs(ids: [String]) async throws -> DrivePostcard {
        calls.append("legs \(ids.joined(separator: ","))")
        return try answer.get()
    }
}

/// One drive's receipt, the web's lib/driveReceipt.ts and components/DriveReceiptSheet.tsx.
final class DriveReceiptTests: XCTestCase {
    private func drive(_ extra: String = "", legs: Int? = nil) throws -> ActivityDrive {
        let merged = legs == nil ? "" : #","round_trip_legs":2,"driving_seconds":3480,"legs":[{"id":"d1","started_at":"2026-09-20T22:00:00Z","ended_at":"2026-09-20T22:29:00Z","distance_mi":9},{"id":"d2","started_at":"2026-09-20T22:40:00Z","ended_at":"2026-09-20T23:05:00Z","distance_mi":9.6}]"#
        let json = #"{"id":"d1","vehicle_id":"v","started_at":"2026-09-20T22:00:00Z","ended_at":"2026-09-20T23:05:00Z","distance_mi":18.6,"energy_used_kwh":6.9,"start_soc_pct":85,"end_soc_pct":80,"avg_speed_mph":31,"max_speed_mph":58,"estimated_cost":0.9,"estimated_currency":"USD"\#(merged)\#(extra)}"#
        return try JSON.decoder().decode(ActivityDrive.self, from: Data(json.utf8))
    }

    private let server = DrivePostcard(route: .init(segments: ["_p~iF~ps|U_ulLnnqC"]), start: .init(label: "Pine Hollow area"), end: .init(label: "Cedar Flat area"))

    private func model(_ d: ActivityDrive, _ parts: ShareParts, share: DriveShare? = nil, ways: [String] = [], full: Bool = false,
                       sample: Bool = false, metric: Bool = false) -> DriveReceipt {
        DriveReceiptLogic.receipt(d, vehicle: "R1T", metric: metric, parts: parts, share: share, ways: ways, full: full, sample: sample, calendar: chicago())
    }

    private var loaded: DriveShare {
        DriveShare(id: "d1", segments: server.route.segments, of: nil, places: DriveShare.Places(start: "Pine Hollow area", end: "Cedar Flat area"), asked: true)
    }

    func testPrivateIsTheDayDistanceTimeEfficiencyAndCharge() throws {
        let m = model(try drive(), .priv, share: loaded).model
        XCTAssertEqual([m.head.0, m.head.1], ["RIVOLT · DRIVE", "R1T"])
        XCTAssertEqual(m.title, "Sunday, September 20")
        XCTAssertEqual(m.sub, "")
        XCTAssertNil(m.map)
        XCTAssertNil(m.ways)
        XCTAssertEqual(m.lines, [])
        XCTAssertEqual(m.totals.map { "\($0.label) \($0.value)" }, ["Efficiency 2.70 mi/kWh", "Battery 85% → 80%"])
        XCTAssertNil(m.cost)
        XCTAssertEqual([m.big.0, m.big.1], ["19 mi", "1 h 05 min"])
        XCTAssertEqual(m.footer, ["Recorded with Rivolt · rivolt.dev/app", "Not affiliated with Rivian."])
        XCTAssertFalse(m.text.contains("area"), m.text)
        XCTAssertEqual(model(try drive(), .priv).says, "Shows the day, distance, driving time, efficiency and charge levels. No places are named. No map.")
    }

    /// The map names states and cities only when places are named on the card (the web's mapNames), and the sentence says so once it does.
    func testTheMapNamesPlacesOnlyWithPlacesOn() throws {
        XCTAssertTrue(model(try drive(), .full, share: loaded, full: true).model.mapNames)
        XCTAssertFalse(model(try drive(), .priv, share: loaded).model.mapNames)
        let says = model(try drive(), .full, share: loaded, full: true).says
        XCTAssertEqual(ShareParts.mapSays(says, named: false), says)
        XCTAssertTrue(ShareParts.mapSays(says, named: true).hasSuffix(" The map names states or larger cities. It leaves out the area around home, the start and the destination."),
                      ShareParts.mapSays(says, named: true))
    }

    func testKilometersFollowTheAccount() throws {
        let m = model(try drive(), .priv, metric: true).model
        XCTAssertEqual(m.big.0, "30 km")
        XCTAssertEqual(m.totals.first?.value, "4.34 km/kWh")
    }

    func testFullDetailsNamesTheAreasTheTimeTheMapAndTheCost() throws {
        let r = model(try drive(), .full, share: loaded, full: true)
        XCTAssertEqual(r.model.title, "Pine Hollow area → Cedar Flat area")
        XCTAssertEqual(r.model.sub, "Sunday, September 20 · 3:00\u{202F}PM – 4:05\u{202F}PM PDT", "the clock as the system writes it, a narrow space before PM")
        XCTAssertEqual(r.model.map, server.route.segments, "the server's cut route, as it came")
        XCTAssertEqual(r.model.cost?.label, "Charging cost (estimate)")
        XCTAssertEqual(r.model.cost?.value, "$0.90")
        XCTAssertEqual(r.says, "Shows the day, start and end time, distance, driving time, start and destination areas, efficiency, charge levels and estimated charging cost. The map leaves out the area around home, the start and the destination.")
    }

    /// The switches alone never add the time of day, and one name alone is never shown.
    func testSwitchesAddNoTimeAndBothEndsOrNeither() throws {
        let places = ShareParts(places: true)
        XCTAssertEqual(model(try drive(), places, share: loaded).model.sub, "Sunday, September 20")
        var half = loaded
        half.places = DriveShare.Places(start: "Pine Hollow area", end: "")
        XCTAssertEqual(model(try drive(), places, share: half).model.title, "Sunday, September 20")
        var same = loaded
        same.places = DriveShare.Places(start: "Pine Hollow area", end: "Pine Hollow area")
        XCTAssertEqual(model(try drive(), places, share: same).model.title, "Pine Hollow area")
        let has = DriveReceiptLogic.has(try drive(), share: loaded)
        let turned = ShareParts.full.turning(\.cost, false, has: has, drive: true)
        XCTAssertFalse(turned.exact, "a switch leaves Full details")
        XCTAssertFalse(DriveReceiptLogic.isFull(turned, has: has))
        XCTAssertTrue(DriveReceiptLogic.isFull(.full, has: has))
        XCTAssertFalse(DriveReceiptLogic.isFull(ShareParts(places: true, map: true, cost: true), has: has), "every switch on is not Full details")
    }

    func testARoundTripSaysSoCountsItsLegsAndAsksForNoNames() async throws {
        let d = try drive(legs: 2)
        let source = Asked(.success(DrivePostcard(route: server.route, of: [0, 1])))
        let share = await DriveReceiptLogic.load(source, drive: d, places: true, previous: nil)
        XCTAssertEqual(source.calls, ["legs d1,d2"])
        XCTAssertNil(share.places)
        XCTAssertFalse(DriveReceiptLogic.has(d, share: share).places)
        let r = model(d, .full, share: share, ways: ["out", "back"], full: true)
        XCTAssertEqual(r.model.head.0, "RIVOLT · ROUND TRIP")
        XCTAssertEqual(r.model.title, "Sunday, September 20")
        XCTAssertTrue(r.model.sub.hasSuffix(" · 2 legs"), r.model.sub)
        XCTAssertEqual(r.model.big.1, "58 min")
        XCTAssertEqual(r.model.ways, TripReceiptModel.Ways(tags: ["out", "back"], out: "There", back: "Back"))
    }

    /// The only route asked for is the server's cut one; names are asked for only with Places on.
    func testTheRouteAndNamesComeOnlyFromTheServersCut() async throws {
        let d = try drive()
        let source = Asked(.success(server))
        let plain = await DriveReceiptLogic.load(source, drive: d, places: false, previous: nil)
        XCTAssertNil(plain.places, "names the server sends unasked are not kept")
        let named = await DriveReceiptLogic.load(source, drive: d, places: true, previous: plain)
        XCTAssertEqual(named.places, DriveShare.Places(start: "Pine Hollow area", end: "Cedar Flat area"))
        XCTAssertEqual(source.calls, ["postcard d1 places=false", "postcard d1 places=true"])
        XCTAssertEqual(model(d, ShareParts(map: true), share: named).model.map, server.route.segments)
        // A failed request for names keeps the map already in hand.
        source.answer = .failure(APIError.transport("x"))
        let after = await DriveReceiptLogic.load(source, drive: d, places: true, previous: plain)
        XCTAssertEqual(after.segments, server.route.segments)
        XCTAssertTrue(after.failed)
        XCTAssertNil(after.noMap)
    }

    func testAShortDriveHasNoMapOrPlacesAndSaysWhy() async throws {
        let d = try drive()
        let source = Asked(.failure(APIError.server(status: 422, message: "x")))
        let share = await DriveReceiptLogic.load(source, drive: d, places: true, previous: nil)
        XCTAssertEqual(share.noMap, "This drive is too short for a map. The start and end are hidden, and too little is left.")
        let has = DriveReceiptLogic.has(d, share: share)
        XCTAssertFalse(has.map)
        XCTAssertFalse(has.places)
        XCTAssertNil(DriveReceiptLogic.missingSays(.full, share: share, places: true), "the reason already says it")
        XCTAssertNil(model(d, .full, share: share, full: true).model.map)
    }

    func testAPartThatIsOnButNotThereIsSaid() {
        let empty = DriveShare(id: "d1", asked: true)
        XCTAssertEqual(DriveReceiptLogic.missingSays(ShareParts(map: true), share: empty, places: false), "This drive has no map that can be shared, so the image leaves it out.")
        var failed = empty
        failed.failed = true
        XCTAssertEqual(DriveReceiptLogic.missingSays(.full, share: failed, places: true), "The places and map couldn't be loaded, so the image leaves them out.")
        XCTAssertNil(DriveReceiptLogic.missingSays(.full, share: nil, places: true), "still on its way")
    }

    func testTheDemoSaysSampleData() throws {
        XCTAssertEqual(model(try drive(), .priv, sample: true).model.sub, "Sample data")
    }

    /// There up to the leg that ends farthest from the start, back after it; nothing when that can't be told (the web's legWays).
    func testWhichWayEachLegGoes() {
        XCTAssertEqual(DriveReceiptLogic.legWays(start: (10, 20), ends: [(10.2, 20.2), (10, 20)]), ["out", "back"])
        XCTAssertEqual(DriveReceiptLogic.legWays(start: (10, 20), ends: [(10.001, 20), (10.2, 20.2), (10, 20)]), [], "back at the start partway")
        XCTAssertEqual(DriveReceiptLogic.legWays(start: (0, 0), ends: [(10.2, 20.2), (0, 0)]), [], "no end or start recorded")
    }

    func testTheFileNameIsTheKindAndTheDay() throws {
        XCTAssertEqual(DriveReceiptLogic.fileName(try drive().startedAt, calendar: chicago()), "rivolt-drive-2026-09-20.png")
    }

    func testTheDrivesChoiceAndThePaperAreKeptApart() {
        let defaults = UserDefaults(suiteName: "drive-receipt-tests")!
        defaults.removePersistentDomain(forName: "drive-receipt-tests")
        ShareMemory.keep(.full, .driveReceipt, userID: "a", defaults: defaults)
        XCTAssertEqual(ShareMemory.parts(.driveReceipt, userID: "a", defaults: defaults), .full)
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: "a", defaults: defaults), .priv)
        XCTAssertEqual(ReceiptTheme.remembered(defaults), .light, "light until one is chosen")
        ReceiptTheme.dark.remember(defaults)
        XCTAssertEqual(ReceiptTheme.remembered(defaults), .dark)
    }

    @MainActor
    func testLightAndDarkPaintDifferentPictures() throws {
        Theme.registerFonts()
        let m = model(try drive(), .full, share: loaded, full: true).model
        let light = try XCTUnwrap(TripReceiptCanvas.png(m, theme: .light))
        let dark = try XCTUnwrap(TripReceiptCanvas.png(m, theme: .dark))
        XCTAssertNotEqual(light, dark)
    }
}
