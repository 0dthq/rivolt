import XCTest
@testable import Rivolt

/// A truck that goes out of signal in the middle of a drive (the web's `driveLostSinceMs` and its Now and Live cases), and the words
/// beside it: the alarm, the share sheet with no map.
final class LostContactTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    private func input(at: Date?, fix: Date?, gear: String = "D") -> NowSummary.Input {
        NowSummary.Input(socPct: 62, rangeKm: 300, chargeTargetPct: 80, gear: gear, powerState: "drive", chargerState: "charger_disconnected",
                         chargerPowerKw: 0, at: at, speedKph: 90, locationFixAt: fix)
    }

    /// The server's frame for a drive that began 30 minutes before `t0`.
    private func snapshot(at: Date, fix: Date?, started: Date) throws -> NowSnapshot {
        let fixLine = fix.map { "\"location_fix_at\":\"\(iso($0))\"," } ?? ""
        let json = """
        {"version":1,"at":"\(iso(at))",\(fixLine)"connection":"live","state":"driving","failed_sleeps_6h":0,
        "drive":{"started_at":"\(iso(started))","distance_mi":12,"duration_s":1800,"energy_kwh":5,"efficiency_mi_per_kwh":2.4}}
        """
        return try JSON.decoder().decode(NowSnapshot.self, from: Data(json.utf8))
    }

    private func state(_ extra: String = "") throws -> VehicleState {
        let json = """
        {"vehicle_id":"v1","battery_level_pct":62,"distance_to_empty":300,"cabin_temp_c":20\(extra)}
        """
        return try JSON.decoder().decode(VehicleState.self, from: Data(json.utf8))
    }

    private let vehicle = Vehicle(id: "v1", vin: "TESTVIN000001", name: "Sample R1S", model: "R1S", modelYear: nil, imageUrl: nil, ota: nil, packKwh: 135)

    // MARK: The rule

    func testADriveWithNoNewPositionForTenMinutesWasLastSeenThen() {
        // The frame is new (Rivian's cloud re-sends the last one), the position is not.
        let lost = NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-601)), now: nil, clock: t0)
        XCTAssertEqual(lost.lostSince, t0.addingTimeInterval(-601))
        XCTAssertEqual(lost.lastSeen, t0.addingTimeInterval(-601))
        XCTAssertEqual(lost.presence, .offline)
        XCTAssertFalse(lost.isCurrent)

        let still = NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-600)), now: nil, clock: t0)
        XCTAssertNil(still.lostSince)
        XCTAssertEqual(still.presence, .live)
    }

    func testWithoutAPositionTimeTheFramesOwnStands() {
        XCTAssertNil(NowSummary(input: input(at: t0.addingTimeInterval(-590), fix: nil), now: nil, clock: t0).lostSince)
        XCTAssertEqual(NowSummary(input: input(at: t0.addingTimeInterval(-700), fix: nil), now: nil, clock: t0).lostSince, t0.addingTimeInterval(-700))
        // Go's zero time is no time at all.
        let zero = Date(timeIntervalSince1970: -62_135_596_800)
        XCTAssertNil(NowSummary(input: input(at: t0, fix: zero), now: nil, clock: t0).lostSince)
    }

    func testTheNewerOfTheTwoPositionsCounts() throws {
        let now = try snapshot(at: t0, fix: t0.addingTimeInterval(-60), started: t0.addingTimeInterval(-1800))
        XCTAssertNil(NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-900)), now: now, clock: t0).lostSince)
    }

    func testADriveIsOfflineByThisRuleAlone() {
        // Four minutes without a frame reads old, not lost.
        let s = NowSummary(input: input(at: t0.addingTimeInterval(-240), fix: nil), now: nil, clock: t0)
        XCTAssertEqual(s.presence, .stale)
    }

    func testOnlyADriveIsLastSeenDriving() {
        let parked = NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-7200), gear: "P"), now: nil, clock: t0)
        XCTAssertNil(parked.lostSince)
        XCTAssertEqual(parked.presence, .live)
    }

    func testCachedNumbersDoNotClaimTheTruckIsLost() {
        var s = NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-900)), now: nil, clock: t0)
        XCTAssertEqual(s.lastSeenDriving, t0.addingTimeInterval(-900))
        s.holdOffline = true
        XCTAssertNil(s.lastSeenDriving)
    }

    func testTheStateCarriesThePositionsTime() throws {
        let s = try state(#","location_fix_at":"2026-12-30T08:31:00Z""#)
        XCTAssertEqual(s.locationFixAt, JSON.parseDate("2026-12-30T08:31:00Z"))
        XCTAssertNil(try state().locationFixAt)
    }

    // MARK: The words

    func testWhenReadsAsTheWebs() throws {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = try XCTUnwrap(TimeZone(identifier: "America/Chicago"))
        let us = Locale(identifier: "en_US")
        let now = try XCTUnwrap(JSON.parseDate("2026-12-31T18:00:00Z")) // Thu 12:00 PM
        func words(_ raw: String) throws -> String {
            LostContact.when(try XCTUnwrap(JSON.parseDate(raw)), now: now, calendar: cal, locale: us).replacingOccurrences(of: "\u{202F}", with: " ")
        }
        XCTAssertEqual(try words("2026-12-31T08:31:00Z"), "2:31 AM")
        XCTAssertEqual(try words("2026-12-30T08:31:00Z"), "Wed 2:31 AM")
        XCTAssertEqual(try words("2026-12-03T08:31:00Z"), "Dec 3 2:31 AM")
    }

    func testTheChipSaysLastSeenDrivingAndTheLineUnderItGoes() throws {
        let seen = t0.addingTimeInterval(-900)
        let s = NowSummary(input: input(at: t0, fix: seen), now: nil, clock: t0)
        let chip = NowChip.text(for: s, clock: t0)
        XCTAssertEqual(chip, "Last seen driving · \(LostContact.when(seen, now: t0))")
        let card = NowCard(vehicle: vehicle, summary: s, clock: t0, v2: true, tidy: true, chip: chip)
        XCTAssertNil(card.freshnessNote)
    }

    // MARK: What is drawn and counted

    /// A lost drive is older than the age at which the screen drops the live drive, and Live still draws it up to where it was last seen.
    func testALostDriveKeepsItsDriveOnLive() {
        XCTAssertTrue(NowSummary(input: input(at: t0, fix: t0.addingTimeInterval(-900)), now: nil, clock: t0).keepsDriveReads)
        XCTAssertTrue(NowSummary(input: input(at: t0, fix: t0), now: nil, clock: t0).keepsDriveReads)
        // Any other old reading still drops them.
        XCTAssertFalse(NowSummary(input: input(at: t0.addingTimeInterval(-7200), fix: nil, gear: "P"), now: nil, clock: t0).keepsDriveReads)
    }

    func testADriveIsDrawnUpToWhereItWasLastSeen() {
        let seen = t0
        let rows = [-60.0, 0, 20, 31, 300].map {
            DriveSample(at: seen.addingTimeInterval($0), lat: 45, lon: -120, speedMph: 40, shiftState: "D", locationFixAt: nil)
        }
        // A sample stored within half a minute after is the last reading itself, placed at that time.
        XCTAssertEqual(LostContact.upToLastSeen(rows, until: seen).map { $0.at.timeIntervalSince(seen) }, [-60, 0, 0])
        XCTAssertEqual(LostContact.upToLastSeen(rows, until: nil).count, 5)
    }

    func testTheDrivesTimeStopsWhereItWasLastSeen() throws {
        let started = t0.addingTimeInterval(-1800)
        let now = try snapshot(at: t0, fix: t0.addingTimeInterval(-1200), started: started)
        let summary = NowSummary(input: input(at: t0, fix: nil), now: now, clock: t0)
        let slot = try XCTUnwrap(NowSlotModel.make(summary: summary, snapshot: now, session: nil, charge: nil, liveDrive: nil, fix: nil, home: nil,
                                                   soft: true, live: false, clock: t0))
        guard case .figures(_, _, _, _, let stats) = slot.content else { return XCTFail("\(slot.content)") }
        XCTAssertEqual(stats.first { $0.label == "Time" }?.value, NowFormat.duration(600))
    }

    // MARK: The alarm and remote charging

    func testTheAlarmIsOffOrSounding() throws {
        for (word, says) in [("false", "Off"), ("inactive", "Off"), ("0", "Off"), ("off", "Off"), ("true", "Sounding"), ("Active", "Sounding"), ("1", "Sounding")] {
            let s = try state(#","alarm_sound_status":"\#(word)""#)
            XCTAssertEqual(LiveStillLogic.truckRows(s).first { $0.label == "Alarm" }?.value, says, word)
        }
        XCTAssertNil(LiveStillLogic.truckRows(try state(#","alarm_sound_status":"snoozed""#)).first { $0.label == "Alarm" })
        XCTAssertTrue(LiveStillLogic.problems(try state(#","alarm_sound_status":"active""#), charging: false).contains("Alarm sounding"))
    }

    func testThereIsNoRemoteChargingRow() throws {
        let s = try state(#","remote_charging_available":"1""#)
        XCTAssertNil(LiveStillLogic.batteryRows(s, vehicle: vehicle, charging: false).first { $0.label == "Remote charging" })
    }

    // MARK: Sharing a drive with no map

    func testADriveWithNoMapSaysWhy() {
        XCTAssertEqual(MoneyShareCard.noMapReason(APIError.server(status: 409, message: "x")), "This drive has no route to draw.")
        XCTAssertEqual(MoneyShareCard.noMapReason(APIError.server(status: 422, message: "x")),
                       "This drive is too short for a map. The start and end are hidden, and too little is left.")
        // A failed read says nothing about the drive.
        XCTAssertNil(MoneyShareCard.noMapReason(APIError.server(status: 503, message: "x")))
        XCTAssertNil(MoneyShareCard.noMapReason(APIError.transport("x")))
    }
}
