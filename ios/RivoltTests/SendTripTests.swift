import XCTest
@testable import Rivolt

/// The server, made up here: nothing in these tests reaches one, let alone Rivian.
private final class Source: SendTripSource, PlannerPrefsSource, @unchecked Sendable {
    var on: Bool? = true
    var may: Bool? = true
    var failure: Error?
    var adapter: Bool?
    var prefsFailure: Error?
    private(set) var prefsRead = 0
    var answer = SendTripOutcome(result: "sent")
    var sendFailure: Error?
    /// Runs while a send is on its way.
    var onSend: (@MainActor () async -> Void)?
    private(set) var asked = 0
    private(set) var checks: [String] = []
    private(set) var sent: [(vehicle: String, body: SendTripBody)] = []

    func serviceEnabled() async throws -> ServiceEnabled {
        asked += 1
        if let failure { throw failure }
        return ServiceEnabled(sendToTruck: on)
    }
    func canSendTrip(vehicleID: String) async throws -> SendTripCheck { checks.append(vehicleID); return SendTripCheck(canSend: may) }
    func sendTrip(vehicleID: String, body: SendTripBody) async throws -> SendTripOutcome {
        sent.append((vehicleID, body))
        await onSend?()
        if let sendFailure { throw sendFailure }
        return answer
    }
    func plannerPrefs() async throws -> PlannerPrefs {
        prefsRead += 1
        if let prefsFailure { throw prefsFailure }
        return PlannerPrefs(driveMode: "", hasAdapter: adapter)
    }
}

@MainActor
final class SendTripTests: XCTestCase {
    private let places = [TripPlace(lat: 1, lon: 1, label: "Home, 1 Main St"), TripPlace(lat: 2, lon: 2, label: "Diner"), TripPlace(lat: 3, lon: 3, label: "Lake, Shore Rd")]

    private func point(_ lat: Double, _ lon: Double, _ name: String = "", _ source: String? = nil, type: String = "waypoint", id: String? = nil) -> [String: Any] {
        var o: [String: Any] = ["Name": name, "Latitude": lat, "Longitude": lon, "WaypointType": type]
        o["Source"] = source
        o["EntityID"] = id
        return o
    }
    private func decode<T: Decodable>(_ type: T.Type, _ o: [String: Any]) throws -> T {
        try JSON.decoder().decode(type, from: JSONSerialization.data(withJSONObject: o))
    }
    private func route(_ w: [String: Any]...) throws -> TripRoute { try decode(TripRoute.self, ["Waypoints": w]) }
    private func day(_ o: [String: Any], _ w: [[String: Any]] = []) throws -> TripMultiday.Day {
        try decode(TripMultiday.Day.self, o.merging(["index": o["index"] ?? 1, "plan": ["Routes": [["Waypoints": w]]]]) { a, _ in a })
    }
    private func end(_ lat: Double, _ lon: Double = 1, _ label: String? = nil) -> [String: Any] {
        var o: [String: Any] = ["latitude": lat, "longitude": lon]
        o["label"] = label
        return o
    }
    private var trip: TripToSend {
        TripToSend(stops: [.init(name: "Home", lat: 1, lon: 1), .init(name: "Diner", lat: 2, lon: 2), .init(name: "Fast charger", placeID: "c-1", planned: true, lat: 2.5, lon: 2.5),
                           .init(name: "Lake", lat: 3, lon: 3)], arrivalPercent: 20, avoidAdapter: false)
    }

    // MARK: What goes (the web's own cases, plan/sendTrip.test.ts)

    func testEveryStopInDrivingOrderAndAChargerWithItsID() throws {
        let r = try route(point(1, 1, "", "origin"), point(1.5, 1.5, "Fast Charge, Town", "planner", type: "charger", id: "c-1"), point(2.0001, 2, "Diner", "via"),
                          point(2.5, 2.5, "Hotel", "overnight"), point(3, 3, "", "destination"))
        XCTAssertEqual(SendTripLogic.stops(r, places: places), [
            .init(name: "Home", address: "Home, 1 Main St", lat: 1, lon: 1),
            .init(name: "Fast Charge, Town", placeID: "c-1", planned: true, lat: 1.5, lon: 1.5),
            .init(name: "Diner", lat: 2, lon: 2),
            .init(name: "Hotel", lat: 2.5, lon: 2.5),
            .init(name: "Lake", address: "Lake, Shore Rd", lat: 3, lon: 3),
        ])
    }

    func testAPlanSavedWithoutSources() throws {
        let r = try route(point(1, 1), point(1.5, 1.5, "Fast charger", type: "charger"), point(2, 2, "x"), point(3, 3))
        let s = SendTripLogic.stops(r, places: places)
        XCTAssertEqual(s.map(\.name), ["Home", "Fast charger", "Diner", "Lake"])
        XCTAssertEqual(s.map(\.planned), [false, true, false, false])
    }

    func testAChargerThePersonAddedStaysWhenRivoltsAreLeftOut() throws {
        let r = try route(point(1, 1, "", "origin"), point(1.5, 1.5, "Picked", "planner", type: "charger", id: "c"), point(2, 2, "Diner", "via", type: "charger", id: "c"), point(3, 3, "", "destination"))
        let t = try XCTUnwrap(SendTripLogic.trip(SendTripLogic.stops(r, places: places), from: PlannedTrip(places: places), hasAdapter: true, needsAdapter: true))
        XCTAssertEqual(SendTripLogic.body(t, withCharging: true, sendID: "id").stops.count, 4)
        XCTAssertEqual(SendTripLogic.body(t, withCharging: false, sendID: "id").stops.map(\.name), ["Home", "Diner", "Lake"])
    }

    func testNothingGoesWhenTheRouteIsNotOfThosePlaces() throws {
        XCTAssertEqual(SendTripLogic.stops(try route(point(1, 1), point(3, 3)), places: [places[0], TripPlace(lat: 41, lon: -95, label: "Omaha")]), [])
        XCTAssertEqual(SendTripLogic.stops(try route(point(8, 8), point(3, 3)), places: places), [])
        XCTAssertEqual(SendTripLogic.stops(try route(point(1, 1), ["Name": "nowhere", "WaypointType": "charger"], point(3, 3)), places: places), [], "a stop with no position")
        XCTAssertEqual(SendTripLogic.stops(try route(point(1, 1), point(3.005, 3)), places: places).map(\.name), ["Home", "Lake"], "moved to a road")
        XCTAssertNil(SendTripLogic.trip([.init(name: "a", lat: 1, lon: 1)], from: PlannedTrip(places: places), hasAdapter: nil, needsAdapter: true))
    }

    func testADayGoesByItsOwnPlaces() throws {
        let d = try day(["start": end(8, 1, "Your truck"), "vias": [end(8.5, 1, "Diner")], "end": end(9, 1, "Town"), "overnight": ["name": "Inn, 5 Hill Rd"]], [point(8, 1), point(8.5, 1), point(9, 1)])
        XCTAssertEqual(SendTripLogic.stops(of: d, after: nil, known: []).map(\.name), ["Your truck", "Diner", "Inn"])
        let last = try day(["start": end(9), "end": end(10, 1, "Lake")], [point(9, 1), point(10, 1)])
        XCTAssertEqual(SendTripLogic.stops(of: last, after: nil, known: []).map(\.name), ["Start", "Lake"])
        XCTAssertEqual(SendTripLogic.stops(of: last, after: nil, known: [TripPlace(lat: 9, lon: 1, label: "Example Inn")]).map(\.name), ["Example Inn", "Lake"], "the app names no ends in its request")
        for o in [["end": end(9)], ["start": end(9)], ["start": NSNull(), "end": end(9)]] as [[String: Any]] {
            XCTAssertEqual(SendTripLogic.stops(of: try day(o, [point(9, 1), point(9, 1)]), after: nil, known: []), [], "\(o)")
        }
    }

    func testADayThatStartsAtTheBackupLeavesFromTheHotel() throws {
        let night = try day(["index": 1, "start": end(40, -100), "end": end(41, -100, "Example Inn"), "overnight": ["name": "Example Inn"],
                             "overnight_backup": ["charger": ["name": "Mill Road Supercharger", "lat": 41.01, "lon": -100.01]]])
        let next = try day(["index": 2, "start": end(41.01, -100.01, "Mill Road Supercharger"), "end": end(43, -100, "Z")], [point(41.01, -100.01), point(43, -100)])
        let s = SendTripLogic.stops(of: next, after: night, known: [])
        XCTAssertEqual(s.map(\.name), ["Example Inn", "Mill Road Supercharger", "Z"])
        XCTAssertEqual(s.map(\.planned), [false, false, false], "the backup always goes")
    }

    func testTheTargetTheAdapterAndTheRoadsToAvoid() throws {
        func made(target: Double?, saved: Bool? = nil, account: Bool? = nil, needs: Bool = true) -> TripToSend? {
            SendTripLogic.trip(trip.stops, from: PlannedTrip(places: places, target: target, hasAdapter: saved), hasAdapter: account, needsAdapter: needs)
        }
        XCTAssertEqual(made(target: 20)?.arrivalPercent, 20)
        XCTAssertNil(made(target: nil)?.arrivalPercent)
        XCTAssertNil(made(target: 140)?.arrivalPercent)
        XCTAssertEqual(made(target: nil)?.avoidAdapter, true, "not said: no adapter")
        XCTAssertEqual(made(target: nil, account: true)?.avoidAdapter, false)
        XCTAssertEqual(made(target: nil, saved: false, account: true)?.avoidAdapter, true, "the trip's own answer comes first")
        XCTAssertEqual(made(target: nil, needs: false)?.avoidAdapter, false, "a truck that needs none")
    }

    func testTheAnswerInWords() {
        XCTAssertTrue(SendTripLogic.words(.init(result: "sent")).text.hasPrefix("Rivian accepted the trip."))
        XCTAssertTrue(SendTripLogic.words(.init(result: "refused", reason: "in_service")).text.contains("in service"))
        XCTAssertTrue(SendTripLogic.words(.init(result: "not_sent", reason: "paused")).text.hasPrefix("The trip was not sent. Rivolt has paused"))
        for r in ["unknown", "", "something new"] { XCTAssertTrue(SendTripLogic.words(.init(result: r)).text.contains("may or may not"), r) }
    }

    func testOnlyARequestTurnedDownCountsAsNotSent() {
        XCTAssertTrue(SendTripLogic.words(SendTripLogic.outcome(of: APIError.server(status: 429, message: ""))).text.hasPrefix("The trip was not sent. Too many requests in a short time."))
        for e in [APIError.server(status: 400, message: ""), .server(status: 403, message: ""), .server(status: 404, message: ""), .server(status: 429, message: ""), .rivianReauth] {
            XCTAssertEqual(SendTripLogic.outcome(of: e).result, "not_sent", "\(e)")
        }
        for e in [URLError(.timedOut), URLError(.notConnectedToInternet), CancellationError(), APIError.server(status: 408, message: ""), APIError.server(status: 502, message: "")] as [Error] {
            XCTAssertEqual(SendTripLogic.outcome(of: e).result, "unknown", "\(e)")
        }
    }

    func testAnIDTheServerTakesNewEachTime() {
        let ids = (0..<50).map { _ in SendTripLogic.newSendID() }
        XCTAssertEqual(Set(ids).count, 50)
        for id in ids { XCTAssertNotNil(id.range(of: "^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$", options: .regularExpression), id) }
    }

    // MARK: The button

    func testNoButtonWithoutTheFeatureOrTheRole() async {
        for (on, may, failure) in [(false, true, nil), (nil, true, nil), (true, false, nil), (true, nil, nil), (true, true, APIError.server(status: 404, message: "")), (true, true, URLError(.timedOut))] as [(Bool?, Bool?, Error?)] {
            let s = Source(), m = SendTripModel()
            (s.on, s.may, s.failure) = (on, may, failure)
            await m.check(vehicleID: "v1", source: s)
            XCTAssertNil(m.allowedFor)
            XCTAssertEqual(s.checks.isEmpty, on != true || failure != nil, "the truck is asked about only with the feature on")
        }
    }

    func testAskedAgainAfterFiveMinutesOrForAnotherTruck() async {
        let s = Source(), m = SendTripModel(), t = Date()
        await m.check(vehicleID: "v1", source: s, now: t)
        await m.check(vehicleID: "v1", source: s, now: t + 299)
        XCTAssertEqual(s.asked, 1)
        await m.check(vehicleID: "v2", source: s, now: t + 299)
        XCTAssertEqual(m.allowedFor, "v2")
        s.on = false
        await m.check(vehicleID: "v2", source: s, now: t + 700)
        XCTAssertNil(m.allowedFor, "switched off")
    }

    func testNothingGoesUntilSendAndTwoQuickPressesAreOne() async {
        let s = Source(), m = SendTripModel()
        await m.send(trip, withCharging: true, source: s)
        await m.check(vehicleID: "v1", source: s)
        await m.send(trip, withCharging: true, source: s)
        m.ask(trip)
        m.cancel(trip)
        await m.send(trip, withCharging: true, source: s)
        XCTAssertTrue(s.sent.isEmpty, "not allowed, not asked, cancelled")
        m.ask(trip)
        s.onSend = { [trip] in
            XCTAssertEqual(m.phase(trip), .sending)
            m.ask(trip)
            m.cancel(trip)
            await m.send(trip, withCharging: true, source: s)
        }
        await m.send(trip, withCharging: true, source: s)
        await m.send(trip, withCharging: true, source: s)
        XCTAssertEqual(s.sent.count, 1)
        XCTAssertEqual(s.sent[0].vehicle, "v1")
        XCTAssertEqual(s.sent[0].body.stops.map(\.name), ["Home", "Diner", "Fast charger", "Lake"])
        XCTAssertEqual(m.phase(trip), .ended(.init(result: "sent")))
        var other = trip
        other.stops.removeLast()
        XCTAssertEqual(m.phase(other), .ready, "an answer never stands under another trip")
    }

    func testALostAnswerIsNotSentAgainAndANewPressIsANewSend() async {
        let s = Source(), m = SendTripModel()
        s.sendFailure = URLError(.networkConnectionLost)
        await m.check(vehicleID: "v1", source: s)
        m.ask(trip)
        await m.send(trip, withCharging: false, source: s)
        XCTAssertEqual(m.phase(trip), .ended(.unknown))
        XCTAssertEqual(s.sent.count, 1)
        m.ask(trip)
        await m.send(trip, withCharging: false, source: s)
        XCTAssertEqual(s.sent.count, 2)
        XCTAssertNotEqual(s.sent[0].body.sendId, s.sent[1].body.sendId)
    }

    func testTheNextSendSaysThatAnEarlierOneGotNoClearAnswer() async {
        let s = Source(), m = SendTripModel()
        await m.check(vehicleID: "v1", source: s)
        func send(_ result: String) async { s.answer = .init(result: result); m.ask(trip); await m.send(trip, withCharging: true, source: s) }
        await send("sent")
        XCTAssertFalse(m.earlierWasUnclear)
        await send("unknown")
        m.ask(trip)
        XCTAssertTrue(m.earlierWasUnclear, "still said once the button is pressed again")
        m.clear()
        XCTAssertTrue(m.earlierWasUnclear, "and under another trip")
        for r in ["not_sent", "refused"] {
            await send(r)
            XCTAssertTrue(m.earlierWasUnclear, "\(r): nothing went, so the one before is as unclear as it was")
        }
        await m.check(vehicleID: "v2", source: s)
        XCTAssertFalse(m.earlierWasUnclear, "nothing went to this truck")
        await m.check(vehicleID: "v1", source: s)
        XCTAssertTrue(m.earlierWasUnclear)
        await send("sent")
        XCTAssertFalse(m.earlierWasUnclear)
    }

    func testTheTruckPickedOnNowIsPlannedForAndSentTo() async throws {
        let m = TripPlanModel(), planner = Trips(plans: true), s = Source(), trucks = try Fixture.decode([Vehicle].self, "vehicles")
        await m.loadTruck(source: planner, vehicles: trucks, chosen: trucks[1].id)
        XCTAssertEqual(m.vehicleID, trucks[1].id)
        XCTAssertEqual(m.truckName, "Second")
        m.destination = PlaceMatch(name: "Lake", latitude: 41, longitude: -95, admin1: nil, country: nil)
        await m.plan(source: planner)
        await m.checkSending(source: s)
        XCTAssertNotNil(m.tripToSend())
        XCTAssertNil(m.cantSend)
        // Another truck is picked: the plan on screen isn't its own.
        await m.loadTruck(source: planner, vehicles: trucks, chosen: trucks[0].id)
        await m.checkSending(source: s)
        XCTAssertEqual(m.sending.allowedFor, trucks[0].id)
        XCTAssertNil(m.tripToSend())
        XCTAssertEqual(m.cantSend, SendTripLogic.otherTruck)
        await m.addVia(AlongCharger(lat: 40.5, lon: -100, name: "Diner"), source: planner)
        XCTAssertNil(m.tripToSend(), "it still starts where the other truck was")
        await m.plan(source: planner)
        let trip = try XCTUnwrap(m.tripToSend())
        m.sending.ask(trip)
        await m.sending.send(trip, withCharging: true, source: s)
        XCTAssertEqual(s.sent.map(\.vehicle), [trucks[0].id])
    }

    func testAPlanMadeBeforeTheTrucksWereLoadedIsPlannedAgainWhenThereAreMore() async throws {
        let trucks = try Fixture.decode([Vehicle].self, "vehicles")
        for (list, sendable) in [(trucks, false), ([trucks[0]], true)] {
            let m = TripPlanModel(), planner = Trips(plans: true), s = Source()
            m.origin = PlaceMatch(name: "Town", latitude: 40, longitude: -105, admin1: nil, country: nil)
            m.destination = PlaceMatch(name: "Lake", latitude: 41, longitude: -95, admin1: nil, country: nil)
            await m.plan(source: planner)
            await m.loadTruck(source: planner, vehicles: list)
            await m.checkSending(source: s)
            XCTAssertEqual(m.tripToSend() != nil, sendable)
            XCTAssertEqual(m.cantSend, sendable ? nil : SendTripLogic.anyTruck)
            await m.plan(source: planner)
            XCTAssertNotNil(m.tripToSend(), "planned again, for the truck on screen")
            XCTAssertNil(m.cantSend)
        }
    }

    func testMoreThanTheServerTakesIsNeverSent() async {
        let s = Source(), m = SendTripModel()
        var long = trip
        long.stops = (0..<26).map { .init(name: "p\($0)", planned: $0 == 5, lat: 1, lon: Double($0)) }
        await m.check(vehicleID: "v1", source: s)
        m.ask(long)
        await m.send(long, withCharging: true, source: s)
        XCTAssertTrue(s.sent.isEmpty)
        await m.send(long, withCharging: false, source: s)
        XCTAssertEqual(s.sent.first?.body.stops.count, 25)
    }

    // MARK: The plan on screen

    func testASavedTripGoesWithItsOwnPlacesWhateverTheFormSays() async throws {
        let saved = try Fixture.decode(SavedTrip.self, "trip_saved_one")
        let r = try XCTUnwrap(SavedTripLogic.restore(saved))
        let m = TripPlanModel(), s = Source()
        await m.loadTruck(source: Trips(), vehicles: try Fixture.decode([Vehicle].self, "vehicles"))
        m.open(r)
        XCTAssertNil(m.tripToSend(), "not before the account may send")
        await m.checkSending(source: s)
        let before = try XCTUnwrap(m.tripToSend())
        XCTAssertEqual(before.stops.first?.name, SavedTripLogic.shortPlace(r.origin.line))
        XCTAssertEqual(before.stops.last?.name, SavedTripLogic.shortPlace(r.destination.line))
        m.destination = PlaceMatch(name: "Omaha", latitude: 41.26, longitude: -95, admin1: nil, country: nil)
        m.origin = nil
        XCTAssertEqual(m.tripToSend(), before)
        // Saved with another destination and its older plan: the two don't belong together.
        var wrong = r
        wrong.destination = PlaceMatch(name: "Omaha", latitude: 41.26, longitude: -95, admin1: nil, country: nil)
        m.open(wrong)
        XCTAssertNil(m.tripToSend())
        var sample = r
        sample.plan.simulated = true
        m.open(sample)
        XCTAssertNil(m.tripToSend(), "a sample truck's plan")
    }

    func testAFreshPlanARePlanAndTwoDaysGoWithWhatEachWasMadeFrom() async throws {
        let m = TripPlanModel(), planner = Trips(plans: true)
        await m.loadTruck(source: planner, vehicles: try Fixture.decode([Vehicle].self, "vehicles"))
        await m.checkSending(source: Source())
        m.destination = PlaceMatch(name: "Lake", latitude: 41, longitude: -95, admin1: nil, country: nil)
        await m.plan(source: planner)
        XCTAssertEqual(m.tripToSend()?.stops.map(\.name), ["Truck", "Lake"])
        XCTAssertEqual(m.tripToSend()?.arrivalPercent, 20)
        m.arrivalTarget = 50
        await m.addVia(AlongCharger(lat: 40.5, lon: -100, name: "Diner"), source: planner)
        XCTAssertEqual(m.tripToSend()?.stops.map(\.name), ["Truck", "Diner", "Lake"])
        XCTAssertEqual(m.tripToSend()?.stops.map(\.planned), [false, false, false], "the person's own stop")
        XCTAssertEqual(m.tripToSend()?.arrivalPercent, 20, "the target it was planned with, not the form's")
        await m.planNight(source: planner, at: .init(name: "Example Inn", lat: 40.6, lon: -98, l2Kw: nil))
        guard case .planned(let trip) = m.night else { return XCTFail("\(m.night)") }
        XCTAssertNil(m.tripToSend(), "each day has its own")
        XCTAssertEqual(trip.days.map { m.tripToSend(day: $0, of: trip)?.stops.map(\.name) }, [["Truck", "Diner", "Example Inn"], ["Example Inn", "Lake"]])
        await m.clearNight(source: planner)
        XCTAssertEqual(m.tripToSend()?.stops.map(\.name), ["Truck", "Diner", "Lake"])
        await m.plan(source: planner)
        XCTAssertEqual(m.tripToSend()?.stops.map(\.name), ["Truck", "Diner", "Lake"], "planned again with its stop")
    }

    private func planned(_ planner: Trips) async throws -> TripPlanModel {
        let m = TripPlanModel()
        await m.loadTruck(source: planner, vehicles: try Fixture.decode([Vehicle].self, "vehicles"))
        m.destination = PlaceMatch(name: "Lake", latitude: 41, longitude: -95, admin1: nil, country: nil)
        await m.plan(source: planner)
        return m
    }

    func testAnAdapterThatIsNotKnownNeverGoesAsNoneAndIsAskedAgain() async throws {
        for failure in [URLError(.timedOut), CancellationError()] as [Error] {
            let s = Source(), m = try await planned(Trips(plans: true))
            (s.adapter, s.prefsFailure) = (true, failure)
            await m.checkSending(source: s)
            XCTAssertNotNil(m.sending.allowedFor)
            XCTAssertNil(m.tripToSend(), "\(failure)")
            XCTAssertEqual(m.cantSend, failure is CancellationError ? nil : SendTripLogic.adapterUnknown, "said when it failed, not when the screen was left")
            s.prefsFailure = nil
            await m.checkSending(source: s)
            XCTAssertEqual(s.prefsRead, 2, "asked again at once, not after five minutes")
            XCTAssertEqual(m.tripToSend()?.avoidAdapter, false)
            XCTAssertNil(m.cantSend)
        }
    }

    func testAnAdapterSwitchedOnInSettingsCountsAtOnce() async throws {
        let s = Source(), m = try await planned(Trips(plans: true))
        await m.checkSending(source: s)
        XCTAssertEqual(m.tripToSend()?.avoidAdapter, true, "read, and not set: none")
        s.adapter = true
        await m.readSettingsNow(source: s) // as when Settings closes
        XCTAssertEqual(m.tripToSend()?.avoidAdapter, false)
    }

    func testAnOldAnswerIsGoneWhenTheTripIsPlannedAgain() async throws {
        let s = Source(), planner = Trips(plans: true), m = try await planned(planner)
        await m.checkSending(source: s)
        let trip = try XCTUnwrap(m.tripToSend())
        m.sending.ask(trip)
        await m.sending.send(trip, withCharging: true, source: s)
        XCTAssertEqual(m.sending.phase(trip), .ended(.init(result: "sent")))
        await m.plan(source: planner)
        XCTAssertEqual(m.tripToSend(), trip)
        XCTAssertEqual(m.sending.phase(trip), .ready)
        m.sending.ask(trip)
        s.onSend = { m.sending.clear(); XCTAssertEqual(m.sending.phase(trip), .sending, "on its way: no second one") }
        await m.sending.send(trip, withCharging: true, source: s)
    }

    func testATripPlannedFromTheTruckSavedAndOpenedStillStartsAtTheTruck() async throws {
        let m = try await planned(Trips(plans: true))
        let inputs = try XCTUnwrap(m.savedInputs()), plan = try XCTUnwrap(m.savedPlan())
        let again = TripPlanModel()
        again.open(try XCTUnwrap(SavedTripLogic.restore(SavedTrip(id: "a", name: "x", inputs: inputs, plan: plan))))
        XCTAssertEqual(again.shown.made?.places.first?.label, "Truck")
    }

    func testASavedTripRemembersItsStopsAdapterAndRoads() async throws {
        var saved = try Fixture.decode(SavedTrip.self, "trip_saved_one")
        guard case .object(var o)? = saved.inputs else { return XCTFail("no inputs") }
        func at(_ lat: Double, _ lon: Double, _ label: String) -> JSONValue { .object(["lat": .number(lat), "lon": .number(lon), "label": .string(label)]) }
        o["extra_stops"] = .array([at(47, -120, "Diner, Main St"), at(47.1, -119, "Example Inn")])
        o["overnight_flags"] = .array([.bool(false), .bool(true)])
        o["has_adapter"] = .bool(false)
        o["route_preferences"] = .object(["avoid_tolls": .bool(true), "avoid_ferries": .bool(false)])
        o["target_soc"] = nil
        saved.inputs = .object(o)
        let m = TripPlanModel(), planner = Trips(plans: true), tolls = RoutePreferences(avoidTolls: true, avoidFerries: false, avoidHighways: false)
        await m.loadTruck(source: planner, vehicles: try Fixture.decode([Vehicle].self, "vehicles"))
        await m.checkSending(source: Source())
        m.open(try XCTUnwrap(SavedTripLogic.restore(saved)), saved: saved)
        let made = try XCTUnwrap(m.shown.made)
        XCTAssertEqual(Array(made.places.dropFirst().dropLast()), [TripPlace(lat: 47, lon: -120, label: "Diner, Main St"), TripPlace(lat: 47.1, lon: -119, label: "Example Inn")])
        XCTAssertNil(made.target, "saved with none")
        XCTAssertEqual(made.hasAdapter, false)
        XCTAssertEqual(made.preferences, tolls)
        // Planned again, it goes as it was planned: with the same settings, and without them when they were left out.
        await m.addVia(AlongCharger(lat: 47.2, lon: -119.5, name: "Lookout"), source: planner)
        XCTAssertEqual(m.tripToSend()?.preferences, tolls)
        XCTAssertTrue(m.tripToSend()?.stops.map(\.name).contains("Lookout") ?? false)
        XCTAssertEqual(m.tripToSend()?.arrivalPercent, 20)
        await m.planWithoutSavedSettings(source: planner)
        XCTAssertNotNil(m.tripToSend())
        XCTAssertNil(m.tripToSend()?.preferences)
    }
}

/// A truck at 40, -105. With `plans`, a planner whose routes pass exactly the points it was asked for.
private struct Trips: TripSource {
    var plans = false
    private static func make<T: Decodable>(_ type: T.Type, _ o: [String: Any]) throws -> T { try JSON.decoder().decode(type, from: JSONSerialization.data(withJSONObject: o)) }
    private static func plan(_ points: [(Double, Double)]) -> [String: Any] {
        ["Routes": [["Waypoints": points.enumerated().map { i, p in
            ["Name": "", "Latitude": p.0, "Longitude": p.1, "WaypointType": "OTHER", "Source": i == 0 ? "origin" : i == points.count - 1 ? "destination" : "via"] as [String: Any]
        }]]]
    }
    func planTrip(_ body: TripPlanRequest) async throws -> TripPlan {
        guard plans else { throw APIError.server(status: 404, message: "") }
        return try Self.make(TripPlan.self, Self.plan(body.waypoints.map { ($0.latitude, $0.longitude) }))
    }
    func planMultiday(_ body: TripMultidayRequest) async throws -> TripMultiday {
        guard plans else { throw APIError.server(status: 404, message: "") }
        var from = (body.origin.lat, body.origin.lon), days: [[String: Any]] = []
        for (i, d) in body.days.enumerated() {
            var day: [String: Any] = ["index": i + 1, "plan": Self.plan([from] + (d.vias ?? []).map { ($0.lat, $0.lon) } + [(d.end.lat, d.end.lon)]), "start": ["latitude": from.0, "longitude": from.1], "end": ["latitude": d.end.lat, "longitude": d.end.lon]]
            if let vias = d.vias { day["vias"] = vias.map { ["latitude": $0.lat, "longitude": $0.lon, "label": $0.label ?? ""] as [String: Any] } }
            if let name = d.overnight?.name { day["overnight"] = ["name": name] }
            days.append(day)
            from = (d.end.lat, d.end.lon)
        }
        return try Self.make(TripMultiday.self, ["days": days])
    }
    func tripZones(_ body: TripZonesRequest) async throws -> TripZones { throw APIError.server(status: 404, message: "") }
    func geocode(_ q: String, count: Int, near: (latitude: Double, longitude: Double)?) async throws -> [PlaceMatch] { [] }
    func vehicleState(id: String) async throws -> VehicleState { throw APIError.server(status: 404, message: "") }
    func truckPosition(id: String) async throws -> TruckPosition { throw APIError.server(status: 404, message: "") }
    func planStart(id: String) async throws -> PlanStart { PlanStart(position: .init(lat: 40, lon: -105)) }
    func overnightCandidates(_ body: OvernightCandidatesRequest) async throws -> OvernightCandidates { OvernightCandidates() }
}
