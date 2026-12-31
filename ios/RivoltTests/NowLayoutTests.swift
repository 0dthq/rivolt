import SwiftUI
import XCTest
@testable import Rivolt

/// Which card Now draws, and that the age of the reading changes its words only.
@MainActor
final class NowLayoutTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private func iso(_ d: Date) -> String { ISO8601DateFormatter().string(from: d) }

    private struct Source: ParkedSeriesSource {
        let answer: ParkedSeries?
        func parkedSeries(vehicleID: String, tz: String) async throws -> ParkedSeries? { answer }
    }

    private func vehicle() throws -> Vehicle { try Fixture.decode([Vehicle].self, "vehicles")[0] }

    private func snapshot(_ state: String, since: Date? = nil, at: Date? = nil) throws -> NowSnapshot {
        let from = since.map { #","state_since":"\#(iso($0))""# } ?? ""
        let sleep = state == "asleep" ? #","asleep":true,"asleep_since":"\#(iso(t0.addingTimeInterval(-7 * 3_600)))""# : ""
        let charge = state == "charging" ? #","charge":{"started_at":"\#(iso(t0.addingTimeInterval(-1500)))","soc_start":41}"# : ""
        let json = #"{"version":1,"at":"\#(iso(at ?? t0))","connection":"live","state":"\#(state)","failed_sleeps_6h":0\#(from)\#(sleep)\#(charge)}"#
        return try JSON.decoder().decode(NowSnapshot.self, from: Data(json.utf8))
    }

    /// The card `age` after its last reading, with the chip Home gives it.
    private func card(_ state: String, age: TimeInterval = 5, charge: NowChargeSeriesModel? = nil, drive: NowDriveSeriesModel? = nil, awaited: Bool = false,
                      parked: NowParkedSeriesModel? = nil, comfort: NowComfort? = nil, since: Date? = nil, trip: LiveDestination? = nil, tripRead: Bool = true, session: LiveSession? = nil) throws -> NowCard {
        let now = try snapshot(state, since: since)
        let input = NowSummary.Input(socPct: 59, rangeKm: 250, chargeTargetPct: 80, gear: state == "driving" ? "D" : "P", powerState: state == "driving" ? "go" : "ready",
                                     chargerState: state == "charging" ? "charging_active" : "", chargerPowerKw: state == "charging" ? 11 : 0, at: t0, packKwh: 100,
                                     speedKph: state == "driving" ? 100 : nil, comfort: comfort)
        let clock = t0.addingTimeInterval(age)
        let summary = NowSummary(input: input, now: now, clock: clock)
        return NowCard(vehicle: try vehicle(), summary: summary, clock: clock, session: session, v2: true, slotOn: true, snapshot: now, truckFix: (40.3, -100.4), tidy: true,
                       chip: NowChip.text(for: summary, clock: clock), destination: trip, destinationRead: tripRead, chargeSeries: charge, parkedSeries: parked, driveSeries: drive, driveAwaited: awaited)
    }

    private func trip(in minutes: Double) throws -> LiveDestination {
        let json = #"{"name":"Test Depot","lat":40.3,"lon":-100.4,"eta":"\#(iso(t0.addingTimeInterval(minutes * 60)))","miles_left":22.3}"#
        return try JSON.decoder().decode(LiveDestination.self, from: Data(json.utf8))
    }

    private func parkedSeries() throws -> ParkedSeries { try Fixture.decode(ParkedSeries.self, "parked_series_overnight") }

    /// The fixture's day, moved to end at `end`.
    private func parked(to end: Date) async throws -> NowParkedSeriesModel {
        let s = try parkedSeries()
        let d = end.timeIntervalSince(s.to)
        let moved = ParkedSeries(version: s.version, from: s.from.addingTimeInterval(d), to: end, parkedSince: s.parkedSince?.addingTimeInterval(d), parked: true, changePct: s.changePct,
                                 points: s.points.map { .init(t: $0.t.addingTimeInterval(d), soc: $0.soc, seg: $0.seg) }, sleeps: [], wakes: [], figures: s.figures, projection: s.projection)
        let m = NowParkedSeriesModel()
        await m.load(source: Source(answer: moved), vehicleID: try vehicle().id)
        return m
    }

    // MARK: The layout

    func testAnOldReadingKeepsTheLayoutOfEveryState() async throws {
        let series = try await parked(to: t0)
        for age in [5.0, 60, 300, 3_600] {
            XCTAssertEqual(try card("charging", age: age, charge: NowChargeSeriesModel()).layout, .charging, "\(age) s")
            XCTAssertEqual(try card("driving", age: age, awaited: true).layout, .driving, "\(age) s")
            XCTAssertEqual(try card("parked", age: age, parked: series).layout, .parked, "\(age) s")
        }
    }

    func testTheOlderCardIsOnlyForAnAnswerWithoutALine() async throws {
        let m = NowParkedSeriesModel()
        XCTAssertEqual(try card("parked", parked: m).layout, .parked, "nothing read yet: the place is held")
        await m.load(source: Source(answer: nil), vehicleID: try vehicle().id)
        XCTAssertEqual(try card("parked", parked: m).layout, .older, "answered without a line")
        await m.load(source: Source(answer: try parkedSeries()), vehicleID: "another")
        XCTAssertEqual(try card("parked", parked: m).layout, .parked, "another truck's answer is not this one's")
        XCTAssertEqual(try card("driving", awaited: false).layout, .older, "the live drive answered without a start")
        XCTAssertEqual(try card("charging", charge: nil).layout, .older, "no start is known for the charge")
    }

    // MARK: What an old reading may say

    func testAnOldChargeSaysNoPowerAndNoFinishTime() throws {
        let live = try card("charging", charge: NowChargeSeriesModel())
        for word in ["Reaches 80", "when done", "Elapsed"] { XCTAssertTrue(live.spoken.contains(word), "\(word): \(live.spoken)") }
        let old = try card("charging", age: 300, charge: NowChargeSeriesModel())
        XCTAssertEqual(old.shownChip, "Last seen 5 min ago")
        for word in ["kilowatts.", "11 kW", "Reaches", " left", "when done", "Elapsed"] { XCTAssertFalse(old.spoken.contains(word), "\(word): \(old.spoken)") }
    }

    /// The age is said once: by the chip, or by the last line where the chip only says "Offline".
    func testTheAgeIsSaidOnce() throws {
        let stale = try card("charging", age: 300, charge: NowChargeSeriesModel())
        XCTAssertEqual(stale.shownChip, "Last seen 5 min ago")
        XCTAssertNil(stale.freshnessNote)
        XCTAssertFalse(stale.spoken.contains("Updated"), stale.spoken)
        let offline = try card("charging", age: 3_600, charge: NowChargeSeriesModel())
        XCTAssertEqual(offline.shownChip, "Offline")
        XCTAssertTrue(try XCTUnwrap(offline.freshnessNote).hasPrefix("Last contact "))
        let asleep = try card("asleep", age: 2_100, parked: NowParkedSeriesModel(), since: t0.addingTimeInterval(-7 * 3_600))
        XCTAssertTrue(try XCTUnwrap(asleep.shownChip).hasPrefix("Asleep · since "))
        XCTAssertTrue(try XCTUnwrap(asleep.freshnessNote).contains("updated 35 min ago"), "this chip names no age")
        XCTAssertTrue(asleep.spoken.contains("updated 35 minutes ago"), asleep.spoken)
    }

    func testAnOfflineTruckIsNotSaidToBeCharging() throws {
        XCTAssertTrue(try card("charging", age: 300, charge: NowChargeSeriesModel()).spoken.contains("Charging to 80"))
        let offline = try card("charging", age: 3_600, charge: NowChargeSeriesModel())
        for word in ["Charging to", "when done"] { XCTAssertFalse(offline.spoken.contains(word), "\(word): \(offline.spoken)") }
    }

    /// A sleeping truck reports rarely: its silence is no old reading, so its sleep and its day run on to now.
    func testASilentSleepingTrucksDayRunsToNow() async throws {
        let c = try await card("asleep", age: 3_600, parked: parked(to: t0.addingTimeInterval(3_600)), since: t0.addingTimeInterval(-7 * 3_600))
        XCTAssertEqual(c.shownChip, "Offline")
        let m = try XCTUnwrap(c.parkedModel)
        XCTAssertEqual(m.axis.right, "now")
        XCTAssertNotNil(m.projection)
        XCTAssertTrue(c.spoken.contains(SpokenText.words(NowFormat.duration(8 * 3_600))), c.spoken)
    }

    func testThePowerIsSpokenOnce() throws {
        let m = NowChargeSeriesModel()
        let rows = (0...10).map { ChargeSample(at: t0.addingTimeInterval(Double($0 * 60 - 600)), batteryLevelPct: 50 + Double($0), chargerPowerKw: 11, packTempAvgC: nil, packTempMinC: nil, packTempMaxC: nil) }
        m.apply(rows, startedAt: t0.addingTimeInterval(-600), now: t0)
        let c = try card("charging", charge: m, session: LiveSession(active: true, powerKw: 12))
        XCTAssertTrue(c.spoken.contains("Battery from 50 percent"), "the graph is spoken too: \(c.spoken)")
        XCTAssertEqual(c.spoken.components(separatedBy: "kilowatts").count, 2, c.spoken)
    }

    /// The arrival is the truck's own clock time: it stays on an older reading, so the card does not move on a return.
    func testTheArrivalStaysUntilTheTruckIsOfflineOrTheTimeHasPassed() throws {
        func arrives(in minutes: Double, age: TimeInterval) throws -> Bool {
            try card("driving", age: age, awaited: true, trip: trip(in: minutes)).spoken.contains("Arrive ")
        }
        XCTAssertTrue(try arrives(in: 47, age: 5))
        XCTAssertTrue(try card("driving", awaited: true, trip: trip(in: 47), tripRead: false).spoken.contains("Arrive "), "its reads fail: the last answer stays")
        XCTAssertFalse(try card("driving", awaited: true, trip: trip(in: 0), tripRead: false).spoken.contains("Arrive "), "but not past its time")
        XCTAssertTrue(try arrives(in: 47, age: 120))
        XCTAssertTrue(try arrives(in: 47, age: 300), "old, not yet lost")
        XCTAssertFalse(try arrives(in: 47, age: 700), "offline")
        XCTAssertFalse(try arrives(in: 1, age: 120), "an old reading's arrival that has passed")
    }

    // MARK: Nothing moves

    private func height(_ v: some View) -> CGFloat {
        UIHostingController(rootView: v.environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: 361, height: 4_000)).height
    }

    /// Every line an old reading leaves out keeps its place. The one line an offline truck adds, "Last contact", is at the card's end.
    private func assertNothingMoves(_ what: String, spacing: CGFloat, ages: [TimeInterval], _ make: (TimeInterval) throws -> NowCard) rethrows {
        let live = try height(make(5))
        for age in ages {
            let old = try make(age)
            let note = old.shownNote.map { height(Text($0).themeText(.subline)) + spacing } ?? 0
            XCTAssertEqual(height(old), live + note, accuracy: 1, "\(what), \(age) s old")
        }
    }

    private struct NoDriveRows: DriveSamplesSource {
        func driveSamples(since: Date, until: Date, vehicleID: String, limit: Int) async throws -> [DriveSample] { [] }
    }

    func testTheChargingCardDoesNotMoveWhenTheReadingAges() throws {
        let session = LiveSession(active: true, timeElapsedSeconds: 1_500, powerKw: 11, kilometersChargedPerHour: 30, rangeAddedKm: 12, totalChargedEnergyKwh: 5)
        XCTAssertTrue(try card("charging", charge: NowChargeSeriesModel(), session: session).spoken.contains("Rate"))
        try assertNothingMoves("charging", spacing: 10, ages: [300, 3_600]) { try card("charging", age: $0, charge: NowChargeSeriesModel(), session: session) }
        let pet = try XCTUnwrap(NowComfort(cabinTempC: nil, preconditioning: nil, petMode: "on", cabinHold: nil))
        try assertNothingMoves("charging with pet mode", spacing: 10, ages: [300]) { try card("charging", age: $0, charge: NowChargeSeriesModel(), comfort: pet, session: session) }
        let plain = try card("charging", charge: NowChargeSeriesModel(), session: session), withPet = try card("charging", charge: NowChargeSeriesModel(), comfort: pet, session: session)
        XCTAssertEqual(height(withPet), height(plain) + height(Text(pet.lineText).themeText(.subline)) + 10, accuracy: 1, "pet mode adds its line alone, not Added and Cost so far again")
    }

    private struct TenMinutesOfDriving: DriveSamplesSource {
        let from: Date
        func driveSamples(since: Date, until: Date, vehicleID: String, limit: Int) async throws -> [DriveSample] {
            (0...60).map { DriveSample(at: from.addingTimeInterval(Double($0 * 10)), lat: 40.3, lon: -100.4, speedMph: 40, shiftState: "D", locationFixAt: nil, batteryLevelPct: 60) }
        }
    }

    /// The card is one element to VoiceOver, so it says the drive graph's words itself.
    func testTheDrivingCardSpeaksItsGraph() async throws {
        let drive = NowDriveSeriesModel(), started = t0.addingTimeInterval(-600)
        await drive.load(source: TenMinutesOfDriving(from: started), vehicleID: try vehicle().id, startedAt: started)
        let spoken = try card("driving", drive: drive).spoken
        XCTAssertTrue(spoken.contains("Speed since "), "the graph is spoken too: \(spoken)")
    }

    func testTheDrivingCardDoesNotMoveWhenTheReadingAges() async throws {
        let drive = NowDriveSeriesModel()
        await drive.load(source: NoDriveRows(), vehicleID: try vehicle().id, startedAt: t0.addingTimeInterval(-600))
        let trip = try self.trip(in: 47), soon = try self.trip(in: 1)
        try assertNothingMoves("driving", spacing: 12, ages: [120, 300]) { try card("driving", age: $0, drive: drive, trip: trip) }
        try assertNothingMoves("an arrival that has passed", spacing: 12, ages: [120]) { try card("driving", age: $0, drive: drive, trip: soon) }
    }

    func testTheParkedCardDoesNotMoveWhenTheReadingAges() async throws {
        let series = try await parked(to: t0)
        let comfort = NowComfort(cabinTempC: 21, preconditioning: nil, petMode: "on", cabinHold: nil)
        try assertNothingMoves("parked", spacing: 10, ages: [7_200]) { try card("parked", age: $0, parked: series, comfort: comfort) }
    }

    func testAnOldDriveSaysNoSpeed() throws {
        XCTAssertTrue(try XCTUnwrap(card("driving", awaited: true).shownChip).hasPrefix("Driving · "))
        let old = try card("driving", age: 120, awaited: true)
        XCTAssertEqual(old.shownChip, "Last seen 2 min ago")
        XCTAssertFalse(old.spoken.contains("per hour"), old.spoken)
    }

    func testAnOldParkedGraphNamesItsTimesInsteadOfNow() async throws {
        let series = try await parked(to: t0)
        let live = try XCTUnwrap(card("parked", parked: series).parkedModel)
        XCTAssertEqual(live.axis.right, "now")
        XCTAssertNotNil(live.projection)
        XCTAssertEqual(try XCTUnwrap(card("parked", age: 300, parked: series).parkedModel).axis.right, "now", "a parked truck reports every few minutes")
        let old = try XCTUnwrap(card("parked", age: 7_200, parked: series).parkedModel)
        XCTAssertEqual(old.axis.right, NowParkedGraphModel.dayClock(t0))
        XCTAssertNil(old.axis.middle)
        XCTAssertNil(old.projection)
        XCTAssertFalse(old.spoken.contains("now"), old.spoken)
    }

    /// The graph's read keeps failing while the truck is read: the new battery is not drawn at the end of the old line, nor its loss said.
    func testANewReadingIsNotPutOnAnOldParkedGraph() async throws {
        let c = try await card("parked", parked: parked(to: t0.addingTimeInterval(-7_200)))
        let m = try XCTUnwrap(c.parkedModel)
        XCTAssertEqual(m.last.pct, try XCTUnwrap(parkedSeries().points.last).soc, accuracy: 0.001)
        XCTAssertFalse(c.spoken.contains("since parked"), c.spoken)
    }

    func testTheParkedCardWithoutAMapSpeaksOfNoMap() async throws {
        let c = try await card("parked", parked: parked(to: t0))
        XCTAssertTrue(c.spoken.contains("Battery while parked"), c.spoken)
        XCTAssertFalse(c.spoken.contains("Map of"), c.spoken)
    }

    func testAnOfflineChargeSaysTheLastContactWhereTheTimeLeftStands() throws {
        let c = try card("charging", age: 3_600, charge: NowChargeSeriesModel())
        XCTAssertTrue(c.chargeAnswer.sub?.hasPrefix("Last contact ") == true, c.chargeAnswer.sub ?? "nil")
        XCTAssertEqual(c.spoken.components(separatedBy: "Last contact").count, 2, c.spoken)
        XCTAssertNil(c.shownNote, "no blank last line under it")
        let old = try card("charging", age: 300, charge: NowChargeSeriesModel())
        XCTAssertFalse(old.chargeAnswer.sub?.hasPrefix("Last contact ") == true)
    }

    // MARK: Another drive

    func testADriveThatBeganAnewWhileAwayIsAnotherOne() throws {
        let first = try snapshot("driving", since: t0.addingTimeInterval(-7_200))
        let back = t0.addingTimeInterval(3_600)
        XCTAssertTrue(NowSnapshot.anotherDrive(first, try snapshot("driving", since: back, at: back)))
        XCTAssertFalse(NowSnapshot.anotherDrive(first, try snapshot("driving", since: t0.addingTimeInterval(40), at: t0.addingTimeInterval(60))), "in P or N for a moment")
        XCTAssertFalse(NowSnapshot.anotherDrive(first, try snapshot("driving", since: t0.addingTimeInterval(-7_170))), "the same start, read a little differently")
        XCTAssertFalse(NowSnapshot.anotherDrive(first, try snapshot("parked", since: t0)))
        XCTAssertFalse(NowSnapshot.anotherDrive(first, try snapshot("driving")), "no start, nothing to tell them apart")
    }
}
