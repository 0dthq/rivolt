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
        await m.removeVia(at: 0, source: src)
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

    /// A saved trip, and the model it is opened in.
    private func opened(_ inputs: JSONValue, days: Bool = false) throws -> (SavedTrip, TripPlanModel) {
        let plan = days ? SavedTripLogic.planBlob(plan: nil, multiday: try Fixture.decode(TripMultiday.self, "trip_plan_multiday"))
                        : SavedTripLogic.planBlob(plan: try Fixture.decode(TripPlan.self, "trip_plan"), multiday: nil)
        let trip = SavedTrip(id: "a", name: "x", inputs: inputs, plan: plan), m = TripPlanModel()
        XCTAssertTrue(SavedTripsModel().open(trip, on: m))
        return (trip, m)
    }
    private func openedWithNights() throws -> (SavedTrip, TripPlanModel) {
        try opened(inputs([diner, inn, lake], ["overnight_flags": .array([.bool(false), .bool(true), .bool(false)])]), days: true)
    }

    func testWhatAnUpdateWouldLoseIsNamed() async throws {
        let src = Planner(), (_, m) = try openedWithNights()
        XCTAssertEqual(m.shown.losses, [], "nothing goes from a trip saved as it was opened")
        await m.clearNight(source: src)
        XCTAssertEqual(m.shown.losses, ["the night at Inn"])
        XCTAssertEqual(SavedTripLogic.lossWords(m.shown.losses), "It is saved with the night at Inn, which the plan on screen doesn't have. To keep it, save this plan as a new trip.")
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        await m.planNight(source: src, at: .init(name: "Other Inn", lat: 40.6, lon: -100, l2Kw: 7))
        XCTAssertEqual(m.shown.losses, ["the night at Inn"], "a night somewhere else is not the saved one")
        await m.clearNight(source: src)
        await m.planNight(source: src, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7))
        XCTAssertEqual(m.shown.losses, [])
        await m.removeVia(at: 0, source: src)
        XCTAssertEqual(m.shown.losses, [], "the person took out the stop, and the night stays")
        XCTAssertTrue(SavedTripLogic.lossWords(["A", "B"]).hasSuffix("To keep them, save this plan as a new trip."))
    }

    /// As on the website: a change to the trip plans its days again, with the same nights.
    func testPlanningAgainKeepsTheNights() async throws {
        let src = Planner(), entry: JSONValue = .object(["lat": .number(40.5), "lon": .number(-100), "until": .string("06:30"), "l2_kw": .number(7), "max_soc_pct": .number(95)])
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        let (_, m) = try opened(inputs([diner, inn, lake], ["overnight_flags": .array([.bool(false), .bool(true), .bool(false)]), "overnight_settings": .array([entry])]), days: true)
        func check(_ when: String, _ stops: [[String]?]) throws {
            let asked = try XCTUnwrap(src.askedDays.last, when)
            XCTAssertEqual(asked.days.map { $0.vias?.compactMap(\.label) }, stops, when)
            XCTAssertEqual(asked.days.first?.end.label, "Inn", when)
            XCTAssertEqual(asked.days.first?.overnight, .init(l2Kw: 7, until: "06:30", maxSocPct: 95, name: "Inn", hookup: nil), when)
            XCTAssertTrue(m.planned2Days, when)
            XCTAssertEqual(m.shown.losses, [], when)
        }
        await m.plan(source: src)
        try check("Plan", [["Diner"], ["Lake"]])
        await m.addVia(AlongCharger(lat: 40.3, lon: -101, name: "Cafe"), source: src)
        try check("a stop before the night", [["Diner", "Cafe"], ["Lake"]])
        XCTAssertEqual(names(m.savedInputs()), ["Diner", "Cafe", "Inn", "Lake"])
        await m.removeVia(at: 2, source: src)
        try check("the only stop of day 2 taken out", [["Diner", "Cafe"], nil])
        await m.replanKeepingStops(source: src)
        try check("another setting", [["Diner", "Cafe"], nil])
        m.arrivalTarget = 40
        await m.plan(source: src)
        try check("another target", [["Diner", "Cafe"], nil])
        XCTAssertEqual(src.askedDays.last?.targetArrivalSocPercent, 40)
        XCTAssertTrue(src.asked.isEmpty, "never as one day")
    }

    func testEveryNightOfASavedTripIsPlannedAgainInItsOrder() async throws {
        let src = Planner(), far = stop("Lodge", 40.9, -96)
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        let (_, m) = try opened(inputs([diner, inn, lake, far], ["overnight_flags": .array([.bool(false), .bool(true), .bool(false), .bool(true)])]), days: true)
        await m.plan(source: src)
        let asked = try XCTUnwrap(src.askedDays.last)
        XCTAssertEqual(asked.days.map(\.end.label), ["Inn", "Lodge", nil])
        XCTAssertEqual(asked.days.map { $0.vias?.compactMap(\.label) }, [["Diner"], ["Lake"], nil])
        XCTAssertEqual(asked.days.map { $0.overnight != nil }, [true, true, false])
        XCTAssertEqual(names(m.savedInputs()), ["Diner", "Inn", "Lake", "Lodge"])
        XCTAssertEqual(fields(m.savedInputs())["overnight_flags"], .array([.bool(false), .bool(true), .bool(false), .bool(true)]))
    }

    func testANightWithNoChargerKeepsItsMorningCharger() async throws {
        let src = Planner(), m = TripPlanModel()
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        m.open(try saved(inputs([])))
        let charger = try JSON.decoder().decode(OvernightCandidates.FastCharger.self, from: Data(#"{"name":"Sample Fast Charge","lat":40.51,"lon":-99.9,"entity_id":"e1"}"#.utf8))
        await m.planNight(source: src, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 0), morning: charger)
        let first = src.askedDays.last?.days.last?.vias
        XCTAssertEqual(first?.count, 1)
        await m.plan(source: src)
        XCTAssertEqual(src.askedDays.count, 2)
        XCTAssertEqual(src.askedDays.last?.days.last?.vias, first)
    }

    func testNightsGoWithTheDestinationAndCanBeLeftOutWhenTheyCantBePlanned() async throws {
        let src = Planner(), (_, m) = try openedWithNights()
        src.failure = APIError.server(status: 400, message: "")
        await m.plan(source: src)
        XCTAssertNil(m.plan)
        XCTAssertEqual(m.nights.map(\.stay.name), ["Inn"], "the next try has them still")
        src.failure = nil
        await m.planInOneDay(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.map(\.latitude), [40, 40.2, 40.8, 41])
        XCTAssertFalse(m.planned2Days)
        XCTAssertEqual(m.nights, [])
        let (_, other) = try openedWithNights()
        other.destination = place("Elsewhere", 35, -90)
        await other.plan(source: src)
        XCTAssertEqual(src.askedDays.count, 1, "a trip to another place starts with no nights, as with no stops")
        XCTAssertEqual(other.shown.losses, ["the night at Inn", "Diner", "Lake"])
    }

    func testTheSettingsOfANightThatGoesAreNamed() async throws {
        let entry: JSONValue = .object(["lat": .number(40.5), "lon": .number(-100), "until": .string("06:30"), "l2_kw": .number(7), "max_soc_pct": .number(95)])
        let (trip, m) = try opened(inputs([inn], ["overnight_flags": .array([.bool(true)]), "overnight_settings": .array([entry])]), days: true)
        await m.clearNight(source: Planner())
        XCTAssertEqual(m.shown.losses, ["the night at Inn (leaving 06:30, charging to 95%)"])
        let plain = inputs([inn], ["overnight_flags": .array([.bool(true)])])
        XCTAssertEqual(SavedTripLogic.losses(trip, inputs: plain, plan: trip.plan), ["the settings of the night at Inn (leaving 06:30, charging to 95%)"])
    }

    func testDaysThatAreMissingTakeTheirNightsWithThem() throws {
        let two = inputs([inn, lake], ["overnight_flags": .array([.bool(true), .bool(true)])])
        let trip = SavedTrip(id: "a", name: "x", inputs: two, plan: nil)
        let plan = SavedTripLogic.planBlob(plan: nil, multiday: try Fixture.decode(TripMultiday.self, "trip_plan_multiday"))
        XCTAssertEqual(SavedTripLogic.losses(trip, inputs: two, plan: plan), ["the night at Lake"], "two days have one night")
        XCTAssertEqual(SavedTripLogic.losses(SavedTrip(id: "a", name: "x", inputs: inputs([]), plan: plan), inputs: inputs([]), plan: nil).count, 1, "a night only the plan names")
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

    private func fields(_ inputs: JSONValue?) -> [String: JSONValue] { if case .object(let o)? = inputs { return o } else { return [:] } }
    private func place(_ name: String, _ lat: Double, _ lon: Double) -> PlaceMatch { PlaceMatch(name: name, latitude: lat, longitude: lon, admin1: nil, country: nil) }

    func testAPlannedAgainTripKeepsTheWebsSettingsAndIsPlannedWithThem() async throws {
        let src = Planner(), m = TripPlanModel()
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        let avoid: JSONValue = .object(["avoid_tolls": .bool(true), "avoid_ferries": .bool(false), "avoid_highways": .bool(false)])
        var named = fields(diner)
        named["place"] = .string("node/1")
        let more: [String: JSONValue] = ["drive_mode": .string("DISTANCE"), "has_adapter": .bool(false), "route_preferences": avoid, "some_new_key": .number(3)]
        m.open(try saved(inputs([.object(named)], more)))
        await m.addVia(AlongCharger(lat: 40.8, lon: -97, name: "Lake"), source: src)
        var o = fields(m.savedInputs())
        for (k, v) in more { XCTAssertEqual(o[k], v, k) }
        XCTAssertEqual(o["starting_soc"], .string("77"))
        XCTAssertEqual(o["target_soc"], .string("30"))
        XCTAssertEqual(o["extra_stops"], .array([.object(named), lake]), "a saved stop keeps all it came with")
        let asked = try XCTUnwrap(src.asked.last)
        XCTAssertEqual(asked.driveMode, "DISTANCE")
        XCTAssertEqual(asked.hasAdapter, false)
        XCTAssertEqual(asked.routePreferences, RoutePreferences(avoidTolls: true, avoidFerries: false, avoidHighways: false))
        XCTAssertEqual(asked.startingSoc, 77)
        await m.planNight(source: src, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7))
        XCTAssertEqual(src.askedDays.last?.routePreferences, asked.routePreferences)
        XCTAssertEqual(src.askedDays.last?.hasAdapter, false)
        XCTAssertEqual(src.askedDays.last?.driveMode, "DISTANCE")
        o = fields(m.savedInputs())
        for (k, v) in more { XCTAssertEqual(o[k], v, k) }
    }

    func testAnUntouchedTripSavesItsPlanBackWhole() throws {
        var blob = fields(SavedTripLogic.planBlob(plan: nil, multiday: try Fixture.decode(TripMultiday.self, "trip_plan_multiday")))
        blob["request"] = .object(["tz": .string("America/Denver")])
        let trip = SavedTrip(id: "a", name: "x", inputs: inputs([]), plan: .object(blob)), m = TripPlanModel()
        m.open(try XCTUnwrap(SavedTripLogic.restore(trip)))
        XCTAssertEqual(m.savedPlan(), trip.plan)
    }

    func testStopsThatGoWithTheDestinationAreNamed() async throws {
        let src = Planner(), (_, m) = try opened(inputs([diner, lake]))
        m.destination = place("Example Destination, exactly", 41.001, -95)
        await m.plan(source: src)
        XCTAssertEqual(m.vias, [])
        XCTAssertEqual(m.shown.losses, ["Diner", "Lake"])
        let (_, moved) = try opened(inputs([diner, lake, diner]))
        moved.startMove(at: 1)
        moved.moveCenter(.init(lat: 40.7, lon: -98), source: NoPreview())
        await moved.confirmMove(source: src)
        XCTAssertEqual(moved.shown.losses, [], "a stop that was moved is still there")
    }

    func testAStopThePersonTookOutIsNotAskedAbout() async throws {
        let src = Planner(), (_, m) = try opened(inputs([diner, lake]))
        await m.removeVia(at: 0, source: src)
        XCTAssertEqual(names(m.savedInputs()), ["Lake"])
        XCTAssertEqual(m.shown.losses, [])
        await m.plan(source: src)
        XCTAssertEqual(m.shown.losses, [], "planned again, it is still their choice")
        m.startMove(at: 0)
        m.moveCenter(.init(lat: 40.7, lon: -98), source: NoPreview())
        await m.confirmMove(source: src)
        await m.removeVia(at: 0, source: src)
        XCTAssertEqual(m.shown.losses, [], "moved, then taken out")
        let (_, without) = try opened(inputs([diner, lake]))
        await without.planWithoutStops(source: src)
        XCTAssertEqual(without.shown.losses, [], "the button names the stops")
        src.failure = APIError.server(status: 500, message: "")
        let (_, failed) = try opened(inputs([diner, lake]))
        await failed.removeVia(at: 0, source: src)
        XCTAssertEqual(failed.shown.inputs?.takenOut, [], "couldn't be planned: it is still there")
    }

    func testWhatGoesWithoutThePersonsDoingIsStillAskedAbout() async throws {
        let src = Planner(), (_, m) = try opened(inputs([diner, lake]))
        await m.removeVia(at: 0, source: src)
        m.destination = place("Example Destination, exactly", 41.001, -95)
        await m.plan(source: src)
        XCTAssertEqual(m.shown.losses, ["Lake"], "they took out only the diner")
        let (_, back) = try opened(inputs([diner]))
        await back.removeVia(at: 0, source: src)
        await back.addVia(AlongCharger(lat: 40.2, lon: -102, name: "Diner"), source: src)
        back.destination = place("Example Destination, exactly", 41.001, -95)
        await back.plan(source: src)
        XCTAssertEqual(back.shown.losses, ["Diner"], "taken out, put back, then gone with the destination")
        let (_, twice) = try opened(inputs([diner, lake, diner]))
        await twice.removeVia(at: 0, source: src)
        XCTAssertEqual(twice.shown.losses, [], "one of two at the same place")
        await twice.replanKeepingStops(source: src)
        XCTAssertEqual(twice.shown.losses, [])
        twice.destination = back.destination
        await twice.plan(source: src)
        XCTAssertEqual(twice.shown.losses, ["Lake", "Diner"], "the other one is not their doing")
        let (_, night) = try openedWithNights()
        await night.clearNight(source: src)
        XCTAssertEqual(night.shown.losses, ["the night at Inn"], "Back to one day doesn't say that the saved night goes")
    }

    /// Every pin dropped on the map has the same name, and so do chargers without one.
    func testAStopTakenOutDoesNotAnswerForAnotherOfTheSameName() async throws {
        let src = Planner(), pin = PlanSheetLogic.droppedName, one = stop(pin, 40.2, -102)
        let other = AlongCharger(lat: 40.8, lon: -97, name: pin), exactly = place("Example Destination, exactly", 41.001, -95)
        let (_, m) = try opened(inputs([one]))
        await m.addVia(other, source: src)
        await m.removeVia(at: 1, source: src)
        XCTAssertEqual(m.vias.map(\.lat), [40.2])
        XCTAssertEqual(m.shown.losses, [])
        m.destination = exactly
        await m.plan(source: src)
        XCTAssertEqual(m.shown.losses, [pin], "they took out the other pin")
        await m.addVia(other, source: src)
        XCTAssertEqual(m.shown.losses, [pin], "nor does a new pin stand for the saved one")
        await m.addVia(AlongCharger(lat: 40.2, lon: -102, name: pin), source: src)
        XCTAssertEqual(m.shown.losses, [], "the saved one is back")
        let (_, two) = try opened(inputs([one, stop(pin, 40.8, -97)]))
        two.startMove(at: 0)
        two.moveCenter(.init(lat: 40.3, lon: -101), source: NoPreview())
        await two.confirmMove(source: src)
        await two.removeVia(at: 0, source: src)
        XCTAssertEqual(two.shown.losses, [], "moved, then taken out")
        two.destination = exactly
        await two.plan(source: src)
        XCTAssertEqual(two.shown.losses, [pin], "only the second")
    }

    func testAnotherNightOfTheSameNameIsNotTheSavedOne() async throws {
        let src = Planner(), (_, m) = try openedWithNights()
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        await m.clearNight(source: src)
        await m.planNight(source: src, at: .init(name: "Inn", lat: 40.7, lon: -98, l2Kw: 7))
        XCTAssertEqual(m.shown.losses, ["the night at Inn"])
    }

    func testSettingsTheFormDoesNotShowAreSaidAndCanBeLeftOut() async throws {
        let roads: JSONValue = .object(["avoid_tolls": .bool(true), "avoid_ferries": .bool(true), "avoid_highways": .bool(false)])
        let src = Planner(), (_, m) = try opened(inputs([diner], ["drive_mode": .string("DISTANCE"), "has_adapter": .bool(true), "route_preferences": roads, "later": .number(1)]))
        XCTAssertEqual(m.savedSettings, "Planned as saved: avoiding tolls and ferries, Conserve drive mode.", "nothing about an adapter the person said nothing about")
        await m.readSettingsNow(source: Now(prefs: .init(driveMode: "EVERYDAY", hasAdapter: false)))
        XCTAssertEqual(m.savedSettings, "Planned as saved: avoiding tolls and ferries, Conserve drive mode, with a Tesla NACS adapter.")
        m.destination = place("Elsewhere", 35, -90)
        await m.plan(source: src)
        XCTAssertNotNil(m.savedSettings, "still planned with them, and said")
        XCTAssertEqual(src.asked.last?.driveMode, "DISTANCE")
        src.failure = APIError.server(status: 500, message: "")
        await m.planWithoutSavedSettings(source: src)
        XCTAssertTrue(m.updateProblem?.hasPrefix("The trip without the saved settings couldn't be planned") == true)
        XCTAssertNotNil(m.savedSettings, "couldn't be planned: the plan has them still")
        src.failure = nil
        await m.planWithoutSavedSettings(source: src)
        XCTAssertNil(m.savedSettings)
        XCTAssertEqual(src.asked.last?.driveMode, "EVERYDAY", "the person's own")
        XCTAssertEqual(src.asked.last?.hasAdapter, false)
        XCTAssertNil(src.asked.last?.routePreferences)
        let o = fields(m.savedInputs())
        XCTAssertNil(o["route_preferences"])
        XCTAssertEqual(o["later"], .number(1), "what this app doesn't know stays")
        let (_, plain) = try opened(inputs([], ["drive_mode": .string("EVERYDAY"), "has_adapter": .bool(false)]))
        XCTAssertNil(plain.savedSettings, "nothing to say about the ordinary ones")
        await plain.readSettingsNow(source: Now(prefs: .init(driveMode: "DISTANCE", hasAdapter: true)))
        XCTAssertEqual(plain.savedSettings, "Planned as saved: All-Purpose drive mode, without a Tesla NACS adapter.")
        let (_, same) = try opened(inputs([], ["drive_mode": .string("DISTANCE"), "has_adapter": .bool(true)]))
        await same.readSettingsNow(source: Now(prefs: .init(driveMode: "DISTANCE", hasAdapter: true)))
        XCTAssertNil(same.savedSettings, "saved with what they have now")
        // Never set, or no longer offered: All-Purpose.
        for mode in ["", "SPORT"] {
            let now = Now(prefs: .init(driveMode: mode, hasAdapter: nil))
            let (_, usual) = try opened(inputs([], ["drive_mode": .string("EVERYDAY")]))
            await usual.readSettingsNow(source: now)
            XCTAssertNil(usual.savedSettings, mode)
            let planner = Planner(), (_, other) = try opened(inputs([], ["drive_mode": .string("DISTANCE")]))
            await other.readSettingsNow(source: now)
            XCTAssertEqual(other.savedSettings, "Planned as saved: Conserve drive mode.", mode)
            await other.planWithoutSavedSettings(source: planner)
            XCTAssertNil(other.savedSettings, mode)
            XCTAssertEqual(planner.asked.last?.driveMode, "EVERYDAY", mode)
            XCTAssertEqual(fields(other.savedInputs())["drive_mode"], .string("EVERYDAY"), mode)
        }
    }

    /// A stop changed while an Update is on its way: the plan with it may come in before or after the save's answer.
    func testAStopChangedWhileTheTripIsSavedLeavesTheRightOnesToAskAbout() async throws {
        let museum = AlongCharger(lat: 40.5, lon: -100, name: "Museum")
        for planLast in [true, false] {
            let src = Planner(), list = SavedTripsModel(), saves = SlowSaves(), (_, m) = try opened(inputs([diner, lake]))
            await m.removeVia(at: 0, source: src)
            let sent = m.shown
            if planLast {
                let answer = SavedTrip(id: "a", name: "x", inputs: sent.savedInputs, plan: sent.savedPlan)
                src.during = { m.saved(answer, for: sent) }
                await m.addVia(museum, source: src)
            } else {
                saves.during = { await m.addVia(museum, source: src) }
                await list.update(sent, on: m, source: saves)
            }
            XCTAssertEqual(names(m.shown.saved?.inputs), ["Lake"])
            XCTAssertEqual(Set(m.vias.map(\.name)), ["Lake", "Museum"])
            XCTAssertEqual(m.shown.losses, [])
            m.destination = place("Example Destination, exactly", 41.001, -95)
            await m.plan(source: src)
            XCTAssertEqual(m.shown.losses, ["Lake"])
        }
        // Taken out while the save that has it is on its way: still their doing.
        let src = Planner(), list = SavedTripsModel(), saves = SlowSaves(), (_, m) = try opened(inputs([diner, lake]))
        await m.plan(source: src)
        saves.during = { await m.removeVia(at: 0, source: src) }
        await list.update(m.shown, on: m, source: saves)
        XCTAssertEqual(names(m.shown.saved?.inputs), ["Diner", "Lake"])
        XCTAssertEqual(m.shown.losses, [])
    }

    /// Saved with a clock time and no zone, starting where the clock isn't the phone's.
    func testAnUntouchedTripIsNotChangedByItsStartsZone() async throws {
        let far = try XCTUnwrap(TimeZone(identifier: TimeZone.current.secondsFromGMT() == 9 * 3600 ? "America/New_York" : "Asia/Tokyo"))
        let morning = String(TripDeparture.wall(Date().addingTimeInterval(3 * 86_400), in: .gmt).prefix(11) + "08:00")
        let src = Planner(), (_, m) = try opened(inputs([diner], ["departure_at": .string(morning), "departure_local": .string(morning)]))
        XCTAssertTrue(m.upToDate)
        src.zone = far.identifier
        await m.lookUpStartZone(source: src)
        XCTAssertEqual(m.departure.at, TripDeparture.moment(morning, in: far))
        XCTAssertTrue(m.upToDate, "nobody changed it")
        XCTAssertEqual(fields(m.savedInputs())["departure_local"], .string(morning))
        XCTAssertEqual(fields(m.savedInputs())["departure_tz"], .string(far.identifier))
        m.pickDeparture(m.departure.at.addingTimeInterval(3600))
        await m.lookUpStartZone(source: src)
        XCTAssertFalse(m.upToDate, "now the person did")
        // The zone comes in while a stop is planned.
        let (_, busy) = try opened(inputs([diner], ["departure_at": .string(morning), "departure_local": .string(morning)]))
        src.during = { await busy.lookUpStartZone(source: src) }
        await busy.replanKeepingStops(source: src)
        XCTAssertEqual(busy.departure.zone, far)
        XCTAssertTrue(busy.upToDate)
    }

    func testAfterASaveTheTripStartsAfresh() async throws {
        let src = Planner(), list = SavedTripsModel(), saves = SlowSaves(), (_, m) = try opened(inputs([diner, lake]))
        await m.removeVia(at: 0, source: src)
        await list.update(m.shown, on: m, source: saves)
        XCTAssertEqual(names(saves.put.last?.body.inputs), ["Lake"])
        XCTAssertEqual(m.shown.losses, [])
        m.destination = place("Example Destination, exactly", 41.001, -95)
        await m.plan(source: src)
        XCTAssertEqual(m.shown.losses, ["Lake"], "of what is saved now")
    }

    func testStopsAndTheNightAreNotChangedAtTheSameTime() async throws {
        let src = Planner(), m = TripPlanModel(), stay = OvernightCandidates.Candidate(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7)
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        m.open(try saved(inputs([diner, lake])))
        src.during = {
            XCTAssertTrue(m.busy)
            await m.removeVia(at: 0, source: src)
            m.startMove(at: 0)
            await m.replanKeepingStops(source: src)
        }
        await m.planNight(source: src, at: stay)
        XCTAssertEqual(src.asked.count, 0)
        XCTAssertNil(m.moving)
        XCTAssertNotNil(m.updateProblem, "a new setting that did not get into the plan is said")
        XCTAssertEqual(src.askedDays.last?.days.map { $0.vias?.map(\.label) }, [["Diner"], ["Lake"]])
        XCTAssertEqual(names(m.savedInputs()), ["Diner", "Inn", "Lake"])
        XCTAssertTrue(m.planned2Days)

        m.open(try saved(inputs([diner, lake])))
        src.during = { await m.planNight(source: src, at: stay) }
        await m.removeVia(at: 0, source: src)
        XCTAssertEqual(src.askedDays.count, 1, "no night is planned for stops about to change")
        XCTAssertEqual(names(m.savedInputs()), ["Lake"])
        XCTAssertFalse(m.busy)
    }

    func testAChangedFormDoesNotChangeTheTripOnScreen() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([diner])))
        m.leaveNow = true
        await m.plan(source: src)
        m.destination = place("Elsewhere", 35, -90)
        m.origin = place("Other Start", 36, -91)
        m.useTruckCharge = false
        m.startingSoc = 40
        func check(_ when: String) {
            let o = fields(m.savedInputs())
            XCTAssertEqual(fields(o["destination"])["label"], .string("Example Destination"), when)
            XCTAssertEqual(fields(o["origin"])["label"], .string("Example Origin"), when)
            XCTAssertEqual(o["starting_soc"], .string("77"), when)
            XCTAssertEqual(m.shownDestination?.name, "Example Destination", when)
        }
        check("the form changed")
        await m.addVia(AlongCharger(lat: 40.8, lon: -97, name: "Lake"), source: src)
        check("a stop was added")
        XCTAssertEqual(src.asked.last?.waypoints.map(\.latitude), [40, 40.2, 40.8, 41])
        XCTAssertEqual(src.asked.last?.startingSoc, 77)
        await m.plan(source: src)
        XCTAssertEqual(src.asked.last?.waypoints.map(\.latitude), [36, 35], "Plan takes the form")
        XCTAssertEqual(fields(fields(m.savedInputs())["destination"])["label"], .string("Elsewhere"))
    }

    func testAnOpenedTripSetsTheFormsChargeAndTarget() async throws {
        let src = Planner(), m = TripPlanModel()
        m.useTruckCharge = false
        m.startingSoc = 55
        m.arrivalTarget = 45
        m.open(try saved(inputs([], ["target_soc": .string("")])))
        XCTAssertEqual([m.startingSoc, m.arrivalTarget, m.plannedTarget], [77, 20, 20])
        await m.plan(source: src)
        XCTAssertEqual(src.asked.last?.startingSoc, 77)
        XCTAssertEqual(src.asked.last?.targetArrivalSocPercent, 20)
        m.open(try saved(inputs([], ["starting_soc": .string("")])))
        XCTAssertTrue(m.useTruckCharge)
        await m.plan(source: src)
        XCTAssertNil(src.asked.last?.startingSoc)
    }

    func testTheSameStayKeepsItsSavedNight() async throws {
        let src = Planner(), stay = OvernightCandidates.Candidate(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7)
        src.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        let entry: JSONValue = .object(["lat": .number(40.5), "lon": .number(-100), "until": .string("06:30"), "l2_kw": .number(7.2), "max_soc_pct": .number(95), "hookup": .string("nema_14_50"), "campground": .bool(true)])
        let flags: JSONValue = .array([.bool(true)])
        let old: [String: JSONValue] = ["overnight_flags": flags, "max_overnight_soc_pct": .number(95), "overnight_l2_kw": .number(7.2), "overnight_departure_local": .string("06:30")]
        for (more, hookup) in [(["overnight_flags": flags, "overnight_settings": .array([entry])], "nema_14_50"), (old, nil)] as [([String: JSONValue], String?)] {
            let m = TripPlanModel()
            m.open(try saved(inputs([inn], more), days: true))
            await m.clearNight(source: src)
            XCTAssertNil(fields(m.savedInputs())["overnight_settings"], "no night, none of its settings")
            await m.planNight(source: src, at: stay)
            let night = try XCTUnwrap(src.askedDays.last?.days.first?.overnight)
            XCTAssertEqual(night, .init(l2Kw: 7.2, until: "06:30", maxSocPct: 95, name: "Inn", hookup: hookup))
            let o = fields(m.savedInputs())
            XCTAssertEqual(o["max_overnight_soc_pct"], .number(95))
            XCTAssertEqual(o["overnight_departure_local"], .string("06:30"))
            if hookup != nil { XCTAssertEqual(o["overnight_settings"], .array([entry])) }
            await m.clearNight(source: src)
            await m.planNight(source: src, at: .init(name: "Other Inn", lat: 40.6, lon: -99, l2Kw: 11))
            XCTAssertEqual(src.askedDays.last?.days.first?.overnight, .init(l2Kw: 11, until: "08:00", maxSocPct: 80, name: "Other Inn"))
        }
    }

    func testTheSavedOrderStaysAndANewStopGoesWhereItFits() async throws {
        let src = Planner(), m = TripPlanModel()
        m.open(try saved(inputs([lake, diner])))
        m.roadLine = [.init(lat: 40, lon: -105), .init(lat: 40.2, lon: -102), .init(lat: 40.8, lon: -97), .init(lat: 41, lon: -95)]
        await m.replanKeepingStops(source: src)
        XCTAssertEqual(m.vias.map(\.name), ["Lake", "Diner"])
        m.open(try saved(inputs([diner, lake])))
        await m.addVia(AlongCharger(lat: 40.5, lon: -100, name: "Midway"), source: src)
        XCTAssertEqual(m.vias.map(\.name), ["Diner", "Midway", "Lake"])
    }

    func testOneOfTwoStopsAtTheSamePlaceIsChangedAlone() async throws {
        let src = Planner(), m = TripPlanModel(), trip = try saved(inputs([diner, lake, diner]))
        m.open(trip)
        await m.removeVia(at: 2, source: src)
        XCTAssertEqual(m.vias.map(\.name), ["Diner", "Lake"])
        m.open(trip)
        await m.reorderVia(at: 2, by: -1, source: src)
        XCTAssertEqual(m.vias.map(\.name), ["Diner", "Diner", "Lake"])
        m.open(trip)
        m.startMove(at: 2)
        m.moveCenter(.init(lat: 40.3, lon: -101), source: NoPreview())
        await m.confirmMove(source: src)
        XCTAssertEqual(m.vias.map(\.lat), [40.2, 40.8, 40.3])
    }

    func testASaveThatEndsAfterAnotherTripOpenedLeavesThatOneToUpdate() async throws {
        let list = SavedTripsModel(), src = SlowSaves(), (first, m) = try opened(inputs([diner]))
        var a = first, b = first
        a.advice = .string("words")
        (b.id, b.name, b.inputs) = ("b", "B", inputs([lake]))
        XCTAssertTrue(list.open(a, on: m))
        src.during = { [b] in
            XCTAssertTrue(list.open(b, on: m))
            XCTAssertEqual(list.saveState, .saving)
            await list.update(m.shown, on: m, source: src)
        }
        await list.update(m.shown, on: m, source: src)
        XCTAssertEqual(src.put.map(\.id), ["a"], "one save at a time")
        XCTAssertEqual(src.put.first?.body.advice, .string("words"), "the advice stays with an unchanged plan")
        XCTAssertEqual(m.shown.saved, b)
        XCTAssertEqual(names(m.savedInputs()), ["Lake"])
        await m.addVia(AlongCharger(lat: 40.2, lon: -102, name: "Diner"), source: Planner())
        await list.update(m.shown, on: m, source: src)
        XCTAssertEqual(src.put.map(\.id), ["a", "b"])
        XCTAssertNil(src.put.last?.body.advice)
        src.during = { [a] in XCTAssertTrue(list.open(a, on: m)) }
        src.failure = APIError.server(status: 500, message: "")
        await list.update(m.shown, on: m, source: src)
        guard case .failed(let words) = list.saveState else { return XCTFail("\(list.saveState)") }
        XCTAssertTrue(words.hasPrefix("“B” wasn't saved."), words)
        XCTAssertEqual(m.shown.saved?.id, "a")
    }

    func testAnAnswerToAnUpdateOfOneTripIsNotSentForAnother() async throws {
        let list = SavedTripsModel(), src = SlowSaves(), (a, m) = try opened(inputs([diner]))
        let asked = m.shown
        var b = a
        b.id = "b"
        XCTAssertTrue(list.open(b, on: m))
        await list.update(asked, on: m, source: src)
        XCTAssertTrue(src.put.isEmpty, "the question was about the trip before")
        XCTAssertTrue(list.open(a, on: m))
        src.during = { m.deletedSaved("a") }
        await list.update(m.shown, on: m, source: src)
        XCTAssertNil(m.shown.saved, "deleted while it was saved: not the one to update any more")
    }

    func testATripDeletedSomewhereElseCanBeSavedAgain() async throws {
        let list = SavedTripsModel(), src = SlowSaves(), (a, m) = try opened(inputs([diner]))
        src.listed = [a]
        await list.load(source: src)
        src.failure = APIError.server(status: 404, message: "")
        await list.update(m.shown, on: m, source: src)
        XCTAssertEqual(list.saveState, .failed("That saved trip is gone. Save this one as a new trip."))
        XCTAssertNil(m.shown.saved, "nothing left to update")
        XCTAssertEqual(list.trips, [])
        src.failure = nil
        src.saves = true
        await list.saveNew(name: a.name, on: m, source: src)
        XCTAssertEqual(list.saveState, .saved(a.name))
        XCTAssertEqual(m.shown.saved?.id, "new")
        XCTAssertEqual(m.shown.saved?.inputs, a.inputs)
        XCTAssertEqual(m.shown.saved?.plan, a.plan)
    }

    func testAChangedStartTakesTheDepartureToItsOwnClock() async throws {
        let morning = TripDeparture.wall(Date().addingTimeInterval(3 * 86_400), in: .gmt).prefix(11) + "08:00"
        let east = try XCTUnwrap(TimeZone(identifier: "America/New_York")), west = try XCTUnwrap(TimeZone(identifier: "America/Los_Angeles"))
        let first = try XCTUnwrap(TripDeparture.moment(String(morning), in: east))
        for known in [true, false] {
            let src = Planner(), (_, m) = try opened(inputs([diner], [
                "departure_at": .string(TripDeparture.wall(first, in: .current)), "departure_local": .string(String(morning)), "departure_tz": .string(east.identifier)]))
            if known { src.zone = west.identifier }
            m.origin = place("Other Start", 36, -119)
            await m.plan(source: src)
            let o = fields(m.savedInputs()), planned = try XCTUnwrap(m.plannedDeparture)
            XCTAssertEqual(o["departure_tz"], known ? .string(west.identifier) : nil, "never the zone of the start before")
            if known { XCTAssertEqual(planned.at, TripDeparture.moment(String(morning), in: west)) }
            XCTAssertEqual(src.asked.last?.departAt, TripPlanLogic.rfc3339(planned.at))
            let again = try XCTUnwrap(SavedTripLogic.departure(o))
            XCTAssertEqual(again.at, planned.at, "opened again, it leaves when it was planned to")
            XCTAssertTrue(m.upToDate)
        }
    }

    func testOnlyAPlanMadeFromTheFormIsSaved() async throws {
        let src = SlowSaves(), planner = Planner(), list = SavedTripsModel()
        planner.days = try Fixture.decode(TripMultiday.self, "trip_plan_multiday")
        let changes: [(String, @MainActor (TripPlanModel) -> Void)] = [
            ("destination", { $0.destination = PlaceMatch(name: "Elsewhere", latitude: 35, longitude: -90) }), ("no destination", { $0.destination = nil }),
            ("origin", { $0.origin = nil }), ("charge", { $0.startingSoc = 40 }), ("the truck's charge", { $0.useTruckCharge = true }),
            ("target", { $0.arrivalTarget = 45 }), ("departure", { $0.leaveNow = false }),
        ]
        for (what, change) in changes {
            let (_, m) = try opened(inputs([diner]))
            XCTAssertTrue(m.upToDate, what)
            change(m)
            XCTAssertFalse(m.upToDate, what)
            await list.update(m.shown, on: m, source: src)
            await list.saveNew(name: "New", on: m, source: src)
            XCTAssertEqual(src.put.count + src.created, 0, what)
        }
        let (_, m) = try opened(inputs([diner], ["target_soc": .string("33")]))
        XCTAssertTrue(m.upToDate, "a target between the steps")
        m.arrivalTarget = 45
        await m.plan(source: planner)
        XCTAssertTrue(m.upToDate, "planned again")
        m.leaveNow = false
        m.pickDeparture(Date().addingTimeInterval(86_400))
        await m.plan(source: planner)
        XCTAssertTrue(m.upToDate)
        await m.planNight(source: planner, at: .init(name: "Inn", lat: 40.5, lon: -100, l2Kw: 7))
        XCTAssertTrue(m.upToDate)
        planner.during = { XCTAssertFalse(m.upToDate, "not while it is planned again") }
        await m.addVia(AlongCharger(lat: 40.8, lon: -97, name: "Lake"), source: planner)
        XCTAssertTrue(m.upToDate)
        await list.update(m.shown, on: m, source: src)
        XCTAssertEqual(src.put.count, 1)
        XCTAssertEqual(names(src.put.last?.body.inputs), ["Diner", "Inn", "Lake"], "the night stays when a stop is added")
    }

    func testSavedValuesThisAppReadsDifferentlyStayAsTheyWere() async throws {
        let (_, m) = try opened(inputs([], ["target_soc": .string("a lot"), "starting_soc": .number(77), "drive_mode": .string("NEW")]))
        await m.plan(source: Planner())
        XCTAssertEqual(fields(m.savedInputs())["target_soc"], .string("a lot"))
        XCTAssertEqual(fields(m.savedInputs())["starting_soc"], .number(77))
        XCTAssertEqual(fields(m.savedInputs())["drive_mode"], .string("NEW"))
        m.arrivalTarget = 45
        await m.plan(source: Planner())
        XCTAssertEqual(fields(m.savedInputs())["target_soc"], .string("45"))
    }

    func testAnotherTripIsNotHeldUpByTheOneBefore() async throws {
        let src = Planner(), (a, m) = try opened(inputs([diner, lake]))
        src.during = {
            XCTAssertTrue(m.updating)
            XCTAssertTrue(SavedTripsModel().open(a, on: m))
            XCTAssertFalse(m.busy)
            XCTAssertNil(m.pendingVias)
            await m.removeVia(at: 1, source: src)
        }
        await m.removeVia(at: 0, source: src)
        XCTAssertEqual(m.vias.map(\.name), ["Diner"], "the later change is the one that counts")
        XCTAssertFalse(m.busy)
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

private struct Now: PlannerPrefsSource { var prefs: PlannerPrefs; func plannerPrefs() async throws -> PlannerPrefs { prefs } }
private struct NoPreview: WhatIfSource { func whatIf(_ body: WhatIfRequest) async throws -> WhatIfResponse { throw APIError.server(status: 404, message: "") } }

/// Saves that keep what was sent. `during` runs once before an answer.
private final class SlowSaves: SavedTripSource, @unchecked Sendable {
    var put: [(id: String, body: SavedTripBody)] = []
    var failure: Error?
    var during: (@MainActor () async -> Void)?
    var listed: [SavedTrip] = []
    func savedTrips() async throws -> [SavedTrip] { listed }
    var created = 0
    var saves = false
    func saveTrip(_ body: SavedTripBody) async throws -> SavedTrip { 
        created += 1
        guard saves else { throw APIError.server(status: 500, message: "") }
        return SavedTrip(id: "new", name: body.name, inputs: body.inputs, plan: body.plan)
    }
    func updateSavedTrip(id: String, _ body: SavedTripBody) async throws -> SavedTrip {
        put.append((id, body))
        let run = during
        during = nil
        await run?()
        if let failure { throw failure }
        return SavedTrip(id: id, name: body.name, inputs: body.inputs, plan: body.plan, advice: body.advice)
    }
    func deleteSavedTrip(id: String) async throws {}
}

/// A planner that keeps what it was asked. `meanwhile` runs once before an answer.
private final class Planner: TripSource, @unchecked Sendable {
    var asked: [TripPlanRequest] = []
    var askedDays: [TripMultidayRequest] = []
    var days: TripMultiday?
    var failure: Error?
    var meanwhile: (@MainActor () -> Void)?
    var during: (@MainActor () async -> Void)?
    private func pause() async {
        let run = meanwhile
        meanwhile = nil
        if let run { await run() }
        let more = during
        during = nil
        await more?()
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
        if let failure { throw failure }
        return try XCTUnwrap(days)
    }
    var zone: String?
    func tripZones(_ body: TripZonesRequest) async throws -> TripZones {
        guard let zone else { throw APIError.server(status: 404, message: "") }
        return TripZones(zones: [zone])
    }
    func geocode(_ q: String, count: Int, near: (latitude: Double, longitude: Double)?) async throws -> [PlaceMatch] { [] }
    func vehicleState(id: String) async throws -> VehicleState { throw APIError.server(status: 404, message: "") }
    func truckPosition(id: String) async throws -> TruckPosition { throw APIError.server(status: 404, message: "") }
    func planStart(id: String) async throws -> PlanStart { PlanStart(position: .init(lat: 40, lon: -105)) }
    func overnightCandidates(_ body: OvernightCandidatesRequest) async throws -> OvernightCandidates { OvernightCandidates() }
}
