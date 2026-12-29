import XCTest
@testable import Rivolt

/// Own road trips (design key own_trips): what is ticked, what is sent, and what the screen says.
@MainActor
final class TripPickerTests: XCTestCase {
    private let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private final class Source: TripPickerSource, @unchecked Sendable {
        var latest: Date?
        var list: [TripActivity] = []
        var readFails: Error?
        var saveFails: Error?
        var asked: [String] = []
        var created: [OwnTripChoice] = []
        var updated: [(String, OwnTripChoice)] = []

        func latestDriveStart(vehicleID: String) async throws -> Date? { latest }
        func tripActivities(from: String, to: String, timeZone: String, vehicleID: String) async throws -> [TripActivity] {
            asked.append("\(from) \(to) \(vehicleID)")
            if let readFails { throw readFails }
            return list.filter { $0.date >= from && $0.date <= to }
        }
        func createOwnTrip(_ choice: OwnTripChoice) async throws -> String {
            if let saveFails { throw saveFails }
            created.append(choice)
            return "own_new"
        }
        func updateOwnTrip(id: String, _ choice: OwnTripChoice) async throws -> String {
            if let saveFails { throw saveFails }
            updated.append((id, choice))
            return id
        }
    }

    private func activities() throws -> [TripActivity] { try Fixture.decode(TripActivityList.self, "trip_activities").activities }
    private func day(_ s: String) -> Date { TripPickerLogic.date(s, calendar: utc)! }
    private func source() throws -> Source {
        let s = Source()
        s.list = try activities()
        s.latest = day("2026-06-15").addingTimeInterval(18 * 3600)
        return s
    }
    private func model(_ trip: WholeTrip? = nil, today: String = "2026-06-20", earliest: Date? = nil) -> TripPickerModel {
        TripPickerModel(trip: trip, vehicleID: "veh-fixture", earliest: earliest, calendar: utc, today: day(today))
    }
    private func ownTrip() throws -> WholeTrip { try Fixture.decode(WholeTrip.self, "whole_trip_own") }

    // MARK: The answers

    func testTheAnswersRead() throws {
        let list = try activities()
        XCTAssertEqual(list.count, 12)
        XCTAssertEqual(list.first { $0.id == "drv_lake" }?.trip?.name, "Lake again")
        XCTAssertEqual(list[4].kwhAdded, 66)
        let own = try ownTrip()
        XCTAssertEqual(own.own, .init(missingDrives: 2, missingCharges: 1))
        XCTAssertEqual(own.replacedBy?.tripId, "own_00000000-0000-4000-8000-0000000000b2")
        let found = try Fixture.decode(WholeTrip.self, "whole_trip")
        XCTAssertNil(found.own)
        XCTAssertNil(found.replacedBy)
        let latest = try JSON.decoder().decode([LatestDrive].self, from: Data(#"[{"ID":"d","StartedAt":"2026-06-15T18:00:00Z"}]"#.utf8))
        XCTAssertEqual(latest.first?.startedAt, day("2026-06-15").addingTimeInterval(18 * 3600))
        let sent = try JSON.requestEncoder().encode(OwnTripChoice(title: "A", driveIds: ["d"], chargeIds: []))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: sent) as? [String: Any])
        XCTAssertEqual(Set(body.keys), ["title", "drive_ids", "charge_ids"])
    }

    // MARK: A new trip

    func testANewTripStartsWithTheLatestTwoWeeksAndNothingTicked() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        XCTAssertEqual(s.asked, ["2026-06-02 2026-06-20 veh-fixture"], "two weeks up to the latest drive, and what came after it")
        XCTAssertEqual(m.days.map(\.date), ["2026-06-15", "2026-06-14", "2026-06-13", "2026-06-12", "2026-06-10"], "the latest first")
        XCTAssertTrue(m.picked.isEmpty)
        XCTAssertFalse(m.canSave)
        XCTAssertFalse(m.hasChanges)
    }

    func testTickingInTheRecentListSavesOnlyThat() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        let inn = s.list.first { $0.id == "chg_inn" }!, there = s.list.first { $0.id == "drv_there" }!
        m.set([inn], true)
        XCTAssertFalse(m.canSave, "a trip has at least one drive")
        m.set([there], true)
        XCTAssertTrue(m.canSave)
        m.title = "  Lake day "
        let id = await m.save(source: s)
        XCTAssertEqual(id, "own_new")
        XCTAssertEqual(s.created, [OwnTripChoice(title: "Lake day", driveIds: ["drv_there"], chargeIds: ["chg_inn"])])
    }

    func testChoosingDaysTicksEverythingInThemButWhatAnotherTripHas() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        // Unticked in the recent list is a tick taken back, not a choice that outlives it.
        m.set([s.list[1]], true)
        m.set([s.list[1]], false)
        m.chooseFirst(day("2026-06-12"))
        XCTAssertFalse(m.canSave, "the days on screen aren't read yet")
        await m.load(source: s)
        XCTAssertEqual(m.days.first?.date, "2026-06-12", "the first day first")
        XCTAssertEqual(m.picked.count, 10)
        XCTAssertFalse(m.picked.contains { $0.id == "drv_lake" })
        m.set(s.list.filter { $0.date == "2026-06-14" }, true)
        XCTAssertFalse(m.picked.contains { $0.id == "drv_lake" }, "a tap on its day doesn't take it either")
        XCTAssertEqual(TripPickerLogic.pickedText(m.picked), "5 drives, 3 charges, 2 failed plug-ins")
        m.set([s.list[6]], false)
        XCTAssertEqual(m.picked.count, 9)
    }

    func testTheDaysStayInOrderAndWithinAYear() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        m.chooseLast(day("2026-06-01"))
        XCTAssertEqual(m.rangeKey, "2026-06-01|2026-06-01", "a last day before the first moves the first")
        m.chooseFirst(day("2026-06-12"))
        XCTAssertEqual(m.rangeKey, "2026-06-12|2026-06-12")
        m.chooseFirst(day("2025-06-01"))
        XCTAssertTrue(m.tooLong)
        let before = s.asked.count
        await m.load(source: s)
        XCTAssertEqual(s.asked.count, before, "not asked for")
        XCTAssertFalse(m.canSave)
        m.chooseFirst(day("2025-06-12"))
        XCTAssertFalse(m.tooLong, "366 days are fine")
    }

    func testFindingTheFirstDaysReadsTheListOnce() async throws {
        let s = try source(), m = model(), key = m.readKey
        await m.load(source: s)
        XCTAssertEqual(m.readKey, key, "the screen doesn't read again by itself")
        XCTAssertEqual(s.asked.count, 1)
        m.chooseLast(day("2026-06-14"))
        XCTAssertNotEqual(m.readKey, key)
    }

    func testOtherDaysAloneAreAChange() throws {
        let m = model(try ownTrip())
        XCTAssertFalse(m.hasChanges)
        m.chooseFirst(day("2026-06-10"))
        XCTAssertTrue(m.hasChanges)
        m.chooseFirst(day("2026-06-12"))
        XCTAssertFalse(m.hasChanges)
    }

    func testAFreeAccountsListStartsWithItsHistory() async throws {
        let s = try source(), m = model(earliest: day("2026-06-12"))
        await m.load(source: s)
        XCTAssertEqual(s.asked, ["2026-06-12 2026-06-20 veh-fixture"])
    }

    func testWithoutDrivesThereIsNothingToPick() async throws {
        let s = try source(), m = model()
        s.latest = nil
        await m.load(source: s)
        XCTAssertEqual(m.phase, .noDrives)
        XCTAssertTrue(s.asked.isEmpty)
    }

    func testAFailedReadKeepsWhatWasTicked() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        m.set([s.list[6]], true)
        s.readFails = URLError(.notConnectedToInternet)
        await m.load(source: s)
        XCTAssertEqual(m.phase, .failed(nil))
        XCTAssertFalse(m.canSave, "only what can be seen is saved")
        s.readFails = nil
        await m.load(source: s)
        XCTAssertEqual(m.picked.map(\.id), ["drv_there"])
    }

    // MARK: Changing a trip

    func testATripRivoltFoundIsSavedAsTheirOwn() async throws {
        let s = try source(), t = try Fixture.decode(WholeTrip.self, "whole_trip"), m = model(t)
        await m.load(source: s)
        XCTAssertEqual(s.asked, ["2026-06-12 2026-06-15 veh-fixture"])
        XCTAssertEqual(m.picked.map(\.id), ["drv_out_1", "chg_fail_1", "chg_fail_2", "chg_mid", "drv_out_2", "drv_there", "chg_inn", "drv_back_1", "chg_mid_2", "drv_back_2"])
        m.set(m.picked.filter { $0.id == "drv_there" }, false)
        m.chooseFirst(day("2026-06-10"))
        await m.load(source: s)
        XCTAssertTrue(m.picked.contains { $0.id == "drv_near" }, "an added day comes ticked")
        XCTAssertFalse(m.picked.contains { $0.id == "drv_there" }, "what was unticked stays so")
        _ = await m.save(source: s)
        XCTAssertEqual(s.created.count, 1)
        XCTAssertTrue(s.updated.isEmpty)
    }

    func testAnOwnTripIsReplacedAndKeepsWhatItLeftOut() async throws {
        let s = try source(), t = try ownTrip()
        s.list.append(TripActivity(kind: .drive, id: "drv_new", vehicleId: "veh-fixture", date: "2026-06-12", startedAt: day("2026-06-12"), endedAt: day("2026-06-12")))
        let m = model(t)
        XCTAssertEqual(m.title, "North loop")
        await m.load(source: s)
        XCTAssertFalse(m.picked.contains { $0.id == "drv_new" }, "a drive of its days that isn't in the trip starts unticked")
        XCTAssertFalse(m.hasChanges)
        let id = await m.save(source: s)
        XCTAssertEqual(id, t.trip.tripId)
        XCTAssertEqual(s.updated.first?.1, OwnTripChoice(title: "North loop", driveIds: ["drv_out_1", "drv_out_2"], chargeIds: ["chg_fail_1", "chg_fail_2", "chg_mid"]))
    }

    // MARK: Not saved

    func testAConflictReadsTheListAgain() async throws {
        let s = try source(), m = model()
        await m.load(source: s)
        m.set([s.list[6]], true)
        s.saveFails = APIError.server(status: 409, message: "in_another_trip")
        s.list[6].trip = OwnTripRef(tripId: "own_other", name: "Other")
        let id = await m.save(source: s)
        XCTAssertNil(id)
        XCTAssertEqual(s.asked.count, 2)
        XCTAssertTrue(m.picked.isEmpty, "the taken one is left out")
        guard case .changed = m.problem else { return XCTFail("\(String(describing: m.problem))") }
    }

    func testEachRefusalSaysWhatToDo() {
        func says(_ status: Int, _ message: String = "", editing: Bool = false) -> String {
            switch TripPickerLogic.saveProblem(APIError.server(status: status, message: message), editing: editing) {
            case .limit: return "limit"
            case .changed(let t), .other(let t): return t
            }
        }
        XCTAssertEqual(says(404, editing: true), TripPickerLogic.deletedElsewhere)
        XCTAssertTrue(says(404).contains("needs an update"))
        XCTAssertTrue(says(403).contains("needs an update"))
        XCTAssertFalse(says(403, APIError.termsRequiredMessage).contains("needs an update"))
        XCTAssertTrue(says(400, "a trip name is at most 80 characters of plain text").hasPrefix("This title can't be used"))
        XCTAssertTrue(says(400, "some of these drives or charges aren't in your history any more").hasPrefix("Some of these drives or charges have changed"))
        XCTAssertEqual(says(402, "outside_free_window"), "limit")
        XCTAssertEqual(says(500), "The trip wasn't saved. Try again in a moment.")
        XCTAssertTrue(TripPickerLogic.deleteProblem(APIError.server(status: 403, message: "")).contains("needs an update"))
        XCTAssertEqual(TripPickerLogic.deleteProblem(URLError(.timedOut)), "The trip wasn't deleted. Try again in a moment.")
    }

    // MARK: Words

    func testTheRowsReadAsOnTheWeb() throws {
        let days = TripPickerLogic.days(try activities())
        XCTAssertEqual(days[1].rows.map(TripPickerLogic.label), ["Drive to the Pine Hollow area", "2 failed plug-ins, Example Charging Pine Hollow",
                                                                  "Fast charge, Example Charging Pine Hollow", "Drive to the Lake Foo area"])
        XCTAssertEqual(days[0].rows.map(TripPickerLogic.label), ["Drive home"])
        XCTAssertEqual(TripPickerLogic.time(days[1].rows[0], calendar: utc).replacingOccurrences(of: "\u{202F}", with: " "), "2:00 PM, 2 h 5 min")
        XCTAssertFalse(TripPickerLogic.time(days[1].rows[1], calendar: utc).contains("min"))
        XCTAssertEqual(days[1].rows.map { TripPickerLogic.amount($0, metric: false) }, ["128 mi", nil, "66 kWh", "121 mi"])
    }

    func testATakenRowNamesItsTrip() {
        let a = day("2026-06-14")
        XCTAssertEqual(TripPickerLogic.inTrip(OwnTripRef(tripId: "own_a", name: "Lake again", startedAt: a, endedAt: a), calendar: utc), "In your trip Lake again")
        XCTAssertEqual(TripPickerLogic.inTrip(OwnTripRef(tripId: "own_a", startedAt: a, endedAt: a), calendar: utc), "In your trip Jun 14")
        XCTAssertEqual(TripPickerLogic.inTrip(OwnTripRef(tripId: "own_a"), calendar: utc), "In an earlier trip")
    }

    func testWhatIsMissingIsCounted() {
        XCTAssertNil(TripPickerLogic.missing(.init(missingDrives: 0, missingCharges: 0)))
        XCTAssertEqual(TripPickerLogic.missing(.init(missingDrives: 1, missingCharges: 0)), "1 drive of this trip is no longer in your history, so the figures leave it out.")
        XCTAssertEqual(TripPickerLogic.missing(.init(missingDrives: 2, missingCharges: 1)), "2 drives and 1 charge of this trip are no longer in your history, so the figures leave them out.")
        XCTAssertEqual(TripPickerLogic.missingBeforeSaving(.init(missingDrives: 2, missingCharges: 1)), "3 activities of this trip are no longer in your history. Saving takes them out of the trip.")
    }
}
