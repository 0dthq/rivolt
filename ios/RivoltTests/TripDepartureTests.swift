import XCTest
@testable import Rivolt

private let phone = TimeZone.current
/// A zone whose clock never reads as the phone's, wherever the test runs, and never changes for summer.
private let away = TimeZone(identifier: phone.secondsFromGMT() == 9 * 3600 ? "Asia/Dubai" : "Asia/Tokyo")!

private final class Source: TripSource, @unchecked Sendable {
    var zone: String?
    var startTz: String?
    /// Asked when a lookup comes in, before it answers.
    var onLookup: (@MainActor () -> Void)?
    var failure: Error?
    private(set) var asked: [TripZonesRequest] = []
    private(set) var plans: [TripPlanRequest] = []
    private(set) var dayRequests: [TripMultidayRequest] = []

    func tripZones(_ body: TripZonesRequest) async throws -> TripZones {
        asked.append(body)
        await onLookup?()
        guard let zone else { throw APIError.server(status: 404, message: "") }
        return TripZones(zones: [zone])
    }
    func planTrip(_ body: TripPlanRequest) async throws -> TripPlan {
        plans.append(body)
        if let failure { throw failure }
        var p = try Fixture.decode(TripPlan.self, "trip_plan")
        p.startTz = startTz
        return p
    }
    func planMultiday(_ body: TripMultidayRequest) async throws -> TripMultiday {
        dayRequests.append(body)
        if let failure { throw failure }
        return try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
    }
    func geocode(_ q: String, count: Int, near: (latitude: Double, longitude: Double)?) async throws -> [PlaceMatch] { [] }
    func vehicleState(id: String) async throws -> VehicleState { throw APIError.server(status: 404, message: "") }
    func truckPosition(id: String) async throws -> TruckPosition { throw APIError.server(status: 404, message: "") }
    func planStart(id: String) async throws -> PlanStart { PlanStart(position: nil) }
    func overnightCandidates(_ body: OvernightCandidatesRequest) async throws -> OvernightCandidates { OvernightCandidates() }
}

@MainActor
final class TripDepartureTests: XCTestCase {
    private let denver = TimeZone(identifier: "America/Denver")!, chicago = TimeZone(identifier: "America/Chicago")!
    private let from = PlaceMatch(name: "Example Origin", latitude: 40, longitude: -105, admin1: nil, country: nil)
    private let to = PlaceMatch(name: "Example Destination", latitude: 41, longitude: -88, admin1: nil, country: nil)

    private func utc(_ s: String) -> Date { ISO8601DateFormatter().date(from: s)! }

    // The same cases as the server's ClockTime: a time the clocks skip is the hour after, one they show twice is the first.
    func testAClockReadingIsTheServersMoment() {
        XCTAssertEqual(TripDeparture.moment("2027-01-20T08:00", in: denver), utc("2027-01-20T15:00:00Z"))
        XCTAssertEqual(TripDeparture.moment("2026-07-20T08:00", in: denver), utc("2026-07-20T14:00:00Z"))
        XCTAssertEqual(TripDeparture.moment("2027-03-14T02:30", in: denver), utc("2027-03-14T09:30:00Z"), "skipped: 3:30 AM")
        XCTAssertEqual(TripDeparture.moment("2027-03-14T03:30", in: denver), utc("2027-03-14T09:30:00Z"))
        XCTAssertEqual(TripDeparture.moment("2026-11-01T01:30", in: denver), utc("2026-11-01T07:30:00Z"), "shown twice: the first")
        XCTAssertEqual(TripDeparture.moment("2026-11-01T08:00", in: denver), utc("2026-11-01T15:00:00Z"))
        for bad in ["", "2027-01-20", "2027-02-30T08:00", "2027-01-20T25:00", "tomorrow"] { XCTAssertNil(TripDeparture.moment(bad, in: denver), bad) }
    }

    func testTheSecondOfTwoEqualHoursIsSentAsAMomentOnly() {
        XCTAssertEqual(TripDeparture(at: utc("2026-11-01T07:30:00Z"), zone: denver).local, "2026-11-01T01:30")
        XCTAssertNil(TripDeparture(at: utc("2026-11-01T08:30:00Z"), zone: denver).local)
        XCTAssertNil(TripDeparture(at: utc("2027-01-20T15:00:00Z")).local, "no zone and not picked: a moment")
    }

    func testAPickedTimeKeepsItsReadingAndAnHourFromNowKeepsItsMoment() {
        let now = utc("2027-01-20T12:00:00Z"), at = utc("2027-01-20T14:00:00Z") // 8 AM in Chicago
        let picked = TripDeparture(at: at, picked: true).on(denver, phone: chicago, now: now)
        XCTAssertEqual(picked.at, utc("2027-01-20T15:00:00Z"))
        XCTAssertEqual(picked.local, "2027-01-20T08:00")
        let moment = TripDeparture(at: at).on(denver, phone: chicago, now: now)
        XCTAssertEqual(moment.at, at)
        XCTAssertEqual(moment.local, "2027-01-20T07:00")
        XCTAssertEqual(picked.on(nil, phone: chicago, now: now).at, at, "and back, when the next start's zone isn't known")
        // 8 AM has passed on the other clock: the moment is kept, never one in the past.
        let late = TripDeparture(at: utc("2027-01-20T15:00:00Z"), zone: denver, picked: true).on(chicago, phone: chicago, now: utc("2027-01-20T14:30:00Z"))
        XCTAssertEqual(late.at, utc("2027-01-20T15:00:00Z"))
        XCTAssertEqual(late.local, "2027-01-20T09:00")
    }

    func testTheClockIsNamedOnlyWhenItReadsAnotherTimeThanThePhones() {
        let at = utc("2027-01-20T15:00:00Z")
        XCTAssertEqual(TripDeparture(at: at, zone: denver).clockNote(phone: chicago), "start's time (\(denver.abbreviation(for: at)!))")
        XCTAssertNil(TripDeparture(at: at, zone: denver).clockNote(phone: denver))
        XCTAssertNil(TripDeparture(at: at).clockNote(phone: chicago))
        let phoenix = TimeZone(identifier: "America/Phoenix")!
        XCTAssertNil(TripDeparture(at: at, zone: phoenix).clockNote(phone: denver), "the same time in winter")
        XCTAssertNotNil(TripDeparture(at: utc("2026-07-20T15:00:00Z"), zone: phoenix).clockNote(phone: denver))
    }

    private func model(picked: Date? = nil) -> TripPlanModel {
        let m = TripPlanModel()
        m.origin = from
        m.destination = to
        m.leaveNow = false
        if let picked { m.pickDeparture(picked) }
        return m
    }
    /// 8 AM two days from now on the phone's clock, and what a date-time field shows for it.
    private var morning: (at: Date, wall: String) {
        let at = Calendar.current.date(bySettingHour: 8, minute: 0, second: 0, of: Date().addingTimeInterval(2 * 86_400))!
        return (at, TripDeparture.wall(at, in: phone))
    }
    private func saved(_ m: TripPlanModel) throws -> [String: JSONValue] {
        guard case .object(let o)? = m.savedInputs() else { throw XCTSkip("no inputs") }
        return o
    }

    func testAPickedTimeIsPlannedAndSavedOnTheStartsClock() async throws {
        let src = Source(), m = model(picked: morning.at)
        src.zone = away.identifier
        await m.lookUpStartZone(source: src)
        XCTAssertNotNil(m.departureClockNote)
        await m.plan(source: src)
        let there = try XCTUnwrap(TripDeparture.moment(morning.wall, in: away))
        XCTAssertEqual(src.plans.first?.departLocal, morning.wall)
        XCTAssertEqual(src.plans.first?.departAt, TripPlanLogic.rfc3339(there))
        XCTAssertEqual(src.asked.count, 1, "asked once per place")
        let o = try saved(m)
        XCTAssertEqual(o["departure_local"], .string(morning.wall))
        XCTAssertEqual(o["departure_tz"], .string(away.identifier))
        XCTAssertEqual(o["departure_at"], .string(TripDeparture.wall(there, in: phone)), "the same moment on the phone's clock")
        // Another time in the form is for the next plan: a save keeps the one that was planned.
        m.pickDeparture(there.addingTimeInterval(86_400))
        XCTAssertEqual(try saved(m)["departure_local"], .string(morning.wall))

        await m.planNight(source: src, at: .init(name: "Sample Inn", lat: 41, lon: -96))
        XCTAssertEqual(src.dayRequests.first?.startLocal, morning.wall)
        XCTAssertEqual(src.dayRequests.first?.startAt, TripPlanLogic.rfc3339(there))
    }

    func testAZoneThatComesAfterPlanIsTappedLeavesTheDayAndTimeShown() async throws {
        let src = Source(), m = model(picked: morning.at)
        src.zone = away.identifier
        await m.plan(source: src)
        XCTAssertEqual(src.plans.first?.departLocal, morning.wall)
        XCTAssertEqual(m.departure.local, morning.wall, "the form shows what it showed")
        // A time changed while the zone was still being asked for is not the one that was tapped.
        let n = model(picked: morning.at)
        src.onLookup = { n.pickDeparture(self.morning.at.addingTimeInterval(86_400)) }
        await n.plan(source: src)
        XCTAssertEqual(src.plans.last?.departLocal, morning.wall)
        XCTAssertEqual(try saved(n)["departure_local"], .string(morning.wall))
    }

    func testWithoutAZoneAPickedTimeIsSentAsPickedAndStaysItOnThePlansClock() async throws {
        let src = Source(), m = model(picked: morning.at)
        await m.lookUpStartZone(source: src)
        XCTAssertNil(m.departureClockNote)
        // The plan names no zone either: saved as picked, with no zone.
        await m.plan(source: src)
        XCTAssertEqual(src.plans.first?.departLocal, morning.wall)
        XCTAssertEqual(try saved(m)["departure_local"], .string(morning.wall))
        XCTAssertNil(try saved(m)["departure_tz"])
        src.startTz = away.identifier
        await m.plan(source: src)
        XCTAssertEqual(src.plans.last?.departLocal, morning.wall)
        XCTAssertNotNil(m.departureClockNote, "the plan said whose clock it is")
        XCTAssertEqual(m.departure.local, morning.wall)
        let o = try saved(m), there = try XCTUnwrap(TripDeparture.moment(morning.wall, in: away))
        XCTAssertEqual(o["departure_at"], .string(TripDeparture.wall(there, in: phone)))
        XCTAssertEqual(o["departure_local"], .string(morning.wall))
        XCTAssertEqual(o["departure_tz"], .string(away.identifier))
        await m.planNight(source: src, at: .init(name: "Sample Inn", lat: 41, lon: -96))
        XCTAssertEqual(src.dayRequests.first?.startAt, TripPlanLogic.rfc3339(there), "the night is planned from the same moment")
        XCTAssertEqual(src.dayRequests.first?.startLocal, morning.wall)
    }

    func testWithoutAZoneAnHourFromNowIsAMoment() async throws {
        let src = Source(), m = model()
        src.startTz = away.identifier
        let at = m.departure.at
        await m.plan(source: src)
        XCTAssertNil(src.plans.first?.departLocal)
        XCTAssertEqual(src.plans.first?.departAt, TripPlanLogic.rfc3339(at))
        XCTAssertEqual(m.departure.at, at)
        XCTAssertEqual(try saved(m)["departure_local"], .string(TripDeparture.wall(at, in: away)))
    }

    func testAFailedTryKeepsThePickedTimeForTheNextOne() async throws {
        let src = Source(), m = model(picked: morning.at)
        src.failure = APIError.server(status: 503, message: "")
        await m.lookUpStartZone(source: src)
        await m.plan(source: src)
        XCTAssertNil(m.plan)
        XCTAssertEqual(m.departure.at, morning.at)
        src.failure = nil
        src.zone = away.identifier
        await m.plan(source: src)
        XCTAssertEqual(src.plans.last?.departLocal, morning.wall, "the time they picked, not its moment on the other clock")
        XCTAssertEqual(m.departure.local, morning.wall)
        XCTAssertEqual(try saved(m)["departure_local"], .string(morning.wall))
    }

    func testAPlanMadeFromNowDropsADepartureThatHasPassed() async throws {
        let src = Source(), m = model(picked: Date().addingTimeInterval(-60))
        await m.plan(source: src)
        XCTAssertNotNil(m.plannedDeparture)
        src.failure = APIError.server(status: 503, message: "")
        await m.replanKeepingStops(source: src)
        XCTAssertNotNil(m.plannedDeparture, "nothing new was planned")
        src.failure = nil
        await m.replanKeepingStops(source: src)
        XCTAssertNil(src.plans.last?.departAt)
        XCTAssertNil(src.plans.last?.departLocal)
        XCTAssertEqual(try saved(m)["departure_at"], .string(""))
        XCTAssertNil(try saved(m)["departure_local"])
    }

    func testNowSendsAndSavesNoTime() async throws {
        let src = Source(), m = model(picked: morning.at)
        src.zone = away.identifier
        m.leaveNow = true
        await m.plan(source: src)
        XCTAssertNil(src.plans.first?.departAt)
        XCTAssertNil(src.plans.first?.departLocal)
        XCTAssertTrue(src.asked.isEmpty, "the plan does not wait for a zone it has no use for")
        let o = try saved(m)
        XCTAssertEqual(o["departure_at"], .string(""))
        XCTAssertNil(o["departure_local"])
    }

    func testAnotherStartTakesThePickedTimeToItsClock() async throws {
        let src = Source(), m = model(picked: morning.at)
        src.zone = away.identifier
        await m.lookUpStartZone(source: src)
        m.origin = to
        XCTAssertNil(m.departureClockNote, "not the old start's name while the new one is asked for")
        src.zone = phone.identifier
        await m.lookUpStartZone(source: src)
        XCTAssertEqual(m.departure.at, morning.at)
        XCTAssertNil(m.departureClockNote)
    }

    func testASavedTripOpensOnItsDepartureAndIsSavedWithItAgain() async throws {
        let there = try XCTUnwrap(TripDeparture.moment(morning.wall, in: away))
        let plan = try Fixture.decode(TripPlan.self, "trip_plan")
        func opened(_ extra: [String: JSONValue]) throws -> TripPlanModel {
            guard case .object(var o) = SavedTripLogic.inputs(origin: (40, -105, "A"), destination: (41, -88, "B"), stay: nil, startingSoc: nil, departure: nil) else { throw XCTSkip("") }
            o.merge(extra) { $1 }
            let m = TripPlanModel()
            m.open(try XCTUnwrap(SavedTripLogic.restore(SavedTrip(id: "x", name: "T", inputs: .object(o), plan: plan.raw))))
            return m
        }
        let zoned: [String: JSONValue] = ["departure_at": .string(TripDeparture.wall(there, in: phone)), "departure_local": .string(morning.wall), "departure_tz": .string(away.identifier)]
        let m = try opened(zoned)
        XCTAssertFalse(m.leaveNow)
        XCTAssertEqual(m.departure.at, there)
        XCTAssertNotNil(m.departureClockNote)
        for (k, v) in zoned { XCTAssertEqual(try saved(m)[k], v) }

        // Saved before that existed: the moment on the phone's clock, also once the start's zone is known.
        let old = try opened(["departure_at": .string(morning.wall)])
        XCTAssertEqual(old.departure.at, morning.at)
        let src = Source()
        src.zone = away.identifier
        await old.lookUpStartZone(source: src)
        XCTAssertEqual(old.departure.at, morning.at)
        XCTAssertEqual(try saved(old)["departure_at"], .string(morning.wall))

        // One that has passed is neither planned nor saved again: the trip leaves now.
        let past = try opened(["departure_at": .string("2026-01-05T08:00")])
        XCTAssertTrue(past.leaveNow)
        XCTAssertGreaterThan(past.departure.at, Date())
        XCTAssertEqual(try saved(past)["departure_at"], .string(""))
        await past.planNight(source: src, at: .init(name: "Sample Inn", lat: 41, lon: -96))
        XCTAssertNil(src.dayRequests.last?.startLocal)
        XCTAssertEqual(try saved(past)["departure_at"], .string(""))
        XCTAssertTrue(try opened([:]).leaveNow)
    }

    func testAnArrivalNamesItsClockWhenTheStartsReadsAnotherTime() throws {
        let r = try XCTUnwrap(try Fixture.decode(TripPlan.self, "trip_plan").best)
        let at = try XCTUnwrap(r.waypoints.last?.arrivalTimeUTC?.date)
        let name = try XCTUnwrap(chicago.abbreviation(for: at))
        XCTAssertTrue(try XCTUnwrap(TripPlanLogic.arrival(r, timeZone: chicago, phoneZone: chicago, startZone: denver)).hasSuffix(name))
        XCTAssertFalse(try XCTUnwrap(TripPlanLogic.arrival(r, timeZone: chicago, phoneZone: chicago, startZone: chicago)).hasSuffix(name))
    }

    func testAPlanNamesItsStartsZone() throws {
        let plan = try JSON.decoder().decode(TripPlan.self, from: Data(#"{"start_tz":"America/Denver","Routes":[]}"#.utf8))
        XCTAssertEqual(plan.startTz, "America/Denver")
        let trip = try JSON.decoder().decode(TripMultiday.self, from: Data(#"{"days":[{"index":1,"plan":{"Routes":[]},"start_tz":"America/Denver"}]}"#.utf8))
        XCTAssertEqual(trip.days.first?.startTz, "America/Denver")
    }
}
