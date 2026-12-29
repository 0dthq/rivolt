import XCTest
@testable import Rivolt

/// The places a trip goes past, from opening it to saving it again.
@MainActor
final class SavedStopsTests: XCTestCase {
    private func stop(_ name: String, _ lat: Double, _ lon: Double) -> JSONValue { .object(["lat": .number(lat), "lon": .number(lon), "label": .string(name)]) }
    private func names(_ inputs: JSONValue?) -> [String] {
        guard case .object(let o)? = inputs, case .array(let stops)? = o["extra_stops"] else { return [] }
        return stops.compactMap { if case .object(let s) = $0, case .string(let n)? = s["label"] { return n } else { return nil } }
    }
    private func inputs(_ stops: [JSONValue], _ more: [String: JSONValue] = [:]) -> JSONValue {
        .object(["origin": stop("Example Origin", 40, -105), "destination": stop("Example Destination", 41, -95), "extra_stops": .array(stops),
                 "target_soc": .string("30"), "starting_soc": .string("77"), "departure_at": .string("")].merging(more) { $1 })
    }
    private func saved(_ inputs: JSONValue, days: Bool = false) throws -> SavedTripLogic.Restored {
        let plan = days ? SavedTripLogic.planBlob(plan: nil, multiday: try Fixture.decode(TripMultiday.self, "trip_plan_multiday"))
                        : SavedTripLogic.planBlob(plan: try Fixture.decode(TripPlan.self, "trip_plan"), multiday: nil)
        return try XCTUnwrap(SavedTripLogic.restore(SavedTrip(id: "a", name: "x", inputs: inputs, plan: plan)))
    }
    private var diner: JSONValue { stop("Diner", 40.2, -102) }
    private var lake: JSONValue { stop("Lake", 40.8, -97) }
    private var inn: JSONValue { stop("Inn", 40.5, -100) }

    func testASavedTripOpensWithItsStopsInOrderAndPlansThemAgain() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([lake, diner])))
        XCTAssertEqual(m.vias.map(\.name), ["Lake", "Diner"])
        m.leaveNow = true
        await m.plan(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.map(\.latitude), [40, 40.8, 40.2, 41])
        XCTAssertEqual(m.vias.map(\.name), ["Lake", "Diner"])
        XCTAssertEqual(names(m.savedInputs()), ["Lake", "Diner"])
    }

    func testAnotherTripHasNoneOfTheStopsBefore() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([])))
        await m.addVia(AlongCharger(lat: 40.2, lon: -102, name: "Diner"), source: src)
        XCTAssertEqual(m.vias.count, 1)
        m.open(try saved(inputs([])))
        XCTAssertEqual(m.vias, [])
        XCTAssertEqual(names(m.savedInputs()), [])
        m.open(try saved(inputs([diner])))
        m.destination = PlaceMatch(name: "Elsewhere", latitude: 35, longitude: -90, admin1: nil, country: nil)
        await m.plan(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.count, 2, "a new destination is a new trip")
        XCTAssertEqual(m.vias, [])
    }

    func testAStopAddedInTheAppIsSavedWithTheTrip() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([])))
        await m.addVia(AlongCharger(lat: 40.2, lon: -102, name: "Diner"), source: src)
        XCTAssertEqual(names(m.savedInputs()), ["Diner"])
        await m.removeVia(m.vias[0].id, source: src)
        XCTAssertEqual(names(m.savedInputs()), [])
    }

    func testAnOpenedTripSavesBackEverythingItCameWith() throws {
        let m = TripPlanModel()
        let whole = inputs([diner, inn, lake, stop("Second Inn", 40.9, -96)], [
            "overnight_flags": .array([.bool(false), .bool(true), .bool(false), .bool(true)]), "max_overnight_soc_pct": .number(70), "has_adapter": .bool(true)])
        m.open(try saved(whole, days: true))
        XCTAssertEqual(m.savedInputs(), whole)
    }

    func testANightKeepsTheStopsOnTheDayTheyFallOn() async throws {
        let src = Planner(), m = TripPlanModel()
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        m.open(try saved(inputs([diner, lake])))
        await m.planNight(source: src, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7))
        XCTAssertEqual(src.askedDays.last?.days.map { $0.vias?.map(\.label) }, [["Diner"], ["Lake"]])
        guard case .object(let o)? = m.savedInputs() else { return XCTFail() }
        XCTAssertEqual(names(m.savedInputs()), ["Diner", "Inn", "Lake"])
        XCTAssertEqual(o["overnight_flags"], .array([.bool(false), .bool(true), .bool(false)]))
    }

    /// A trip saved with its nights, and the model it is opened in.
    private func openedWithNights() throws -> (SavedTrip, TripPlanModel) {
        let plan = SavedTripLogic.planBlob(plan: nil, multiday: try Fixture.decode(TripMultiday.self, "trip_plan_multiday"))
        let trip = SavedTrip(id: "a", name: "x", inputs: inputs([diner, inn, lake], ["overnight_flags": .array([.bool(false), .bool(true), .bool(false)])]), plan: plan)
        let m = TripPlanModel()
        m.open(try XCTUnwrap(SavedTripLogic.restore(trip)))
        return (trip, m)
    }

    func testAnUpdateThatWouldDropANightIsAskedFirst() async throws {
        let src = Planner(), (trip, m) = try openedWithNights()
        func lost() -> String? { SavedTripLogic.nightsLost(trip, inputs: m.savedInputs(), plan: m.savedPlan()) }
        XCTAssertNil(lost(), "nothing goes from a trip saved as it was opened")
        await m.plan(source: src)
        XCTAssertEqual(lost(), "It is saved with 1 night. The plan on screen has none. To keep it, save this plan as a new trip.")
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        await m.planNight(source: src, at: .init(name: "Other Inn", lat: 40.5, lon: -100, l2Kw: 7))
        XCTAssertNil(lost(), "another place for the same night is a choice")

        let three = SavedTrip(id: "a", name: "x", inputs: inputs([inn, lake], ["overnight_flags": .array([.bool(true), .bool(true)])]), plan: nil)
        XCTAssertEqual(SavedTripLogic.nightsLost(three, inputs: m.savedInputs(), plan: m.savedPlan()),
                       "It is saved with 2 nights. The plan on screen has 1. To keep them, save this plan as a new trip.")
        XCTAssertNotNil(SavedTripLogic.nightsLost(trip, inputs: trip.inputs, plan: nil), "the days of the plan count too")
        XCTAssertNil(SavedTripLogic.nightsLost(SavedTrip(id: "b", name: "y", inputs: inputs([diner])), inputs: inputs([]), plan: nil))
    }

    func testAChangedDailyLimitLeavesTheNightsOfAnOpenedTrip() throws {
        let (trip, m) = try openedWithNights()
        m.drivingLimitChanged()
        XCTAssertTrue(m.planned2Days)
        XCTAssertEqual(m.savedPlan(), trip.plan)
    }

    func testBackToOneDayPlansTheWholeWayOfAnOpenedTrip() async throws {
        let src = Planner(), (trip, m) = try openedWithNights()
        src.failure = APIError.server(status: 400, message: "")
        await m.clearNight(source: src)
        XCTAssertTrue(m.planned2Days, "no answer: the days stay")
        XCTAssertTrue(m.updateProblem?.hasPrefix("One day couldn't be planned") == true, m.updateProblem ?? "nil")
        XCTAssertEqual(m.savedPlan(), trip.plan)
        src.failure = nil
        await m.clearNight(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.map(\.latitude), [40, 40.2, 40.8, 41], "to the destination, past the stops")
        XCTAssertFalse(m.planned2Days)
        XCTAssertEqual(m.plan?.raw, try Fixture.decode(TripPlan.self, "trip_plan_rivian_shape").raw)
        XCTAssertEqual(names(m.savedInputs()), ["Diner", "Lake"])
    }

    func testATripThatFailsWithItsStopsKeepsThemAndCanBePlannedWithout() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([diner])))
        src.failure = APIError.server(status: 400, message: "")
        await m.plan(source: src)
        guard case .failed = m.state else { return XCTFail("\(m.state)") }
        XCTAssertEqual(m.vias.map(\.name), ["Diner"])
        src.failure = nil
        await m.planWithoutStops(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.count, 2)
        XCTAssertNotNil(m.plan)
        XCTAssertEqual(names(m.savedInputs()), [])
    }

    func testTheNightGoesWhereTheWayIsShortest() {
        let vias = [PlanVia(lat: 40.2, lon: -102, name: "a"), PlanVia(lat: 40.8, lon: -97, name: "b")]
        func at(_ lon: Double, _ v: [PlanVia]) -> Int { TripPlanLogic.nightIndex(v, origin: (40, -105), stay: (40.4, lon), destination: (41, -95)) }
        XCTAssertEqual([-104, -100, -95.5].map { at($0, vias) }, [0, 1, 2])
        XCTAssertEqual(at(-100, []), 0)
    }

    func testAnAnswerForTheTripBeforeDoesNotReplaceTheOneOpened() async throws {
        for step in ["plan", "stop", "night"] {
            let src = Planner(), m = TripPlanModel()
            src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
            m.open(try saved(inputs([])))
            let opened = try saved(inputs([lake]))
            src.meanwhile = { m.open(opened) }
            switch step {
            case "plan": await m.plan(source: src)
            case "stop": await m.addVia(AlongCharger(lat: 40.2, lon: -102, name: "Diner"), source: src)
            default: await m.planNight(source: src, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7))
            }
            XCTAssertNil(src.meanwhile, step)
            XCTAssertEqual(m.vias.map(\.name), ["Lake"], step)
            XCTAssertEqual(m.night, .none, step)
            XCTAssertEqual(m.plan?.raw, opened.plan.raw, step)
            XCTAssertFalse(m.updating, step)
        }
    }
}

/// A planner that keeps what it was asked. `meanwhile` runs once before an answer.
private final class Planner: TripSource, @unchecked Sendable {
    var asked: [TripPlanRequest] = []
    var askedDays: [TripMultidayRequest] = []
    var days: TripMultiday?
    var failure: Error?
    var meanwhile: (@MainActor () -> Void)?
    private func pause() async {
        let run = meanwhile
        meanwhile = nil
        if let run { await run() }
    }
    func planTrip(_ body: TripPlanRequest) async throws -> TripPlan {
        asked.append(body)
        await pause()
        if let failure { throw failure }
        return try Fixture.decode(TripPlan.self, "trip_plan_rivian_shape")
    }
    func planMultiday(_ body: TripMultidayRequest) async throws -> TripMultiday {
        askedDays.append(body)
        await pause()
        return try XCTUnwrap(days)
    }
    func tripZones(_ body: TripZonesRequest) async throws -> TripZones { throw APIError.server(status: 404, message: "") }
    func geocode(_ q: String, count: Int, near: (latitude: Double, longitude: Double)?) async throws -> [PlaceMatch] { [] }
    func vehicleState(id: String) async throws -> VehicleState { throw APIError.server(status: 404, message: "") }
    func truckPosition(id: String) async throws -> TruckPosition { throw APIError.server(status: 404, message: "") }
    func planStart(id: String) async throws -> PlanStart { PlanStart(position: .init(lat: 40, lon: -105)) }
    func overnightCandidates(_ body: OvernightCandidatesRequest) async throws -> OvernightCandidates { OvernightCandidates() }
}
