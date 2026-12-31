import XCTest
@testable import Rivolt

/// Road trips: the server's answers, the words and figures (the web's), what the page loads and what a rename does.
@MainActor
final class WholeTripTests: XCTestCase {
    private let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private func trip() throws -> WholeTrip { try Fixture.decode(WholeTrip.self, "whole_trip") }
    private func list() throws -> RoadTripList { try Fixture.decode(RoadTripList.self, "road_trips") }
    private func rows() throws -> (drives: [String: ActivityDrive], charges: [String: ActivityCharge]) {
        let r = try Fixture.decode(ActivityResponse.self, "whole_trip_activity")
        return (Dictionary(uniqueKeysWithValues: r.drives.map { ($0.id, $0) }), Dictionary(uniqueKeysWithValues: r.charges.map { ($0.id, $0) }))
    }

    func testTheAnswerReadsWithTheDriveIDsOfTheWaysUnchanged() throws {
        let t = try trip()
        XCTAssertEqual(t.directions["drv_out_1"], "out", "an id with an underscore is a key, not a field name")
        XCTAssertEqual(t.days.count, 4)
        XCTAssertEqual(t.days[0].plans.first?.comparison?.metrics?.count, 6)
        XCTAssertNil(t.trip.shownName)
        XCTAssertEqual(WholeTripLogic.subtitle(t, calendar: utc), "Trip, 4 days")
        var named = t
        named.trip.name = "North loop"
        XCTAssertEqual(WholeTripLogic.subtitle(named, calendar: utc), "Jun 12 to Jun 15, 4 days")
    }

    func testATripWithNothingToPointOutOpens() throws {
        var o = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("whole_trip")) as? [String: Any])
        o["insights"] = NSNull()
        o["trouble"] = NSNull()
        let t = try JSON.decoder().decode(WholeTrip.self, from: JSONSerialization.data(withJSONObject: o))
        XCTAssertTrue(t.insights.isEmpty && t.trouble.isEmpty)
        XCTAssertEqual(t.days, try trip().days)
    }

    @MainActor
    func testTheLegendNamesNoWayWhenNoneIsKnown() {
        let drive = { (way: TripWay) in ActivityMapModel.Drive(id: way.rawValue, startedAt: Date(), points: [], way: way) }
        XCTAssertEqual(ActivityMapModel.legendWays([drive(.local), drive(.local)]), [])
        XCTAssertEqual(ActivityMapModel.legendWays([drive(.out)]), [.out])
        var errand = drive(.local)
        errand.unnamed = true
        XCTAssertEqual(ActivityMapModel.legendWays([drive(.out), errand]), [.out])
    }

    func testDatesFollowThePhonesZoneAndADaysLabelNeverShifts() throws {
        let t = try trip().trip
        XCTAssertEqual(WholeTripLogic.dates(t, calendar: utc), "Jun 12 to Jun 15")
        XCTAssertEqual(WholeTripLogic.dates(t.startedAt, t.startedAt.addingTimeInterval(3600), calendar: utc), "Jun 12")
        var tokyo = utc
        tokyo.timeZone = TimeZone(identifier: "Asia/Tokyo")!
        XCTAssertEqual(WholeTripLogic.dates(t, calendar: tokyo), "Jun 12 to Jun 16")
        XCTAssertEqual(WholeTripLogic.dayLabel("2026-06-12"), "Fri, Jun 12")
        XCTAssertEqual(WholeTripLogic.dayLabel("soon"), "soon")
    }

    func testDistancesAndMinutes() {
        XCTAssertEqual(WholeTripLogic.distance(1516.4, metric: false), "1,516 mi")
        XCTAssertEqual(WholeTripLogic.distance(100, metric: true), "161 km")
        XCTAssertEqual([45, 60, 125, 59.6].map(WholeTripLogic.minutes), ["45 min", "1 h", "2 h 5 min", "1 h"])
    }

    func testTheListSaysWhatTheWebsDoes() throws {
        let l = try list()
        func line(_ i: Int) -> String { WholeTripLogic.listLine(l.trips[i], metric: false, calendar: utc).replacingOccurrences(of: "·\u{00A0}", with: "· ") }
        XCTAssertFalse(WholeTripLogic.listLine(l.trips[0], metric: false, calendar: utc).contains("· "), "a line can break before a dot, not after it")
        XCTAssertEqual(line(0), "516 mi · 2 fast charges · 1 with no price")
        XCTAssertEqual(line(1), "May 22 to May 25 · 412 mi · 1 fast charge")
        XCTAssertEqual(line(2), "301 mi · 1 fast charge · 1 with no price")
        XCTAssertEqual(line(3), "655 mi · 3 fast charges")
        XCTAssertEqual(l.trips.prefix(4).map { WholeTripLogic.listEstimate($0, currency: l.currency) }, ["Includes $26.40 estimated", nil, nil, "Estimated"], "a line of its own, without a dot")
        XCTAssertNil(WholeTripLogic.listCost(l.trips[2], currency: "USD").text, "no price at all is not $0.00")
    }

    func testAPeriodLongerThanTheServerAnswersForIsItsLastYear() {
        let now = Date(timeIntervalSince1970: 1_800_000_000), day: TimeInterval = 86_400
        let month = WholeTripLogic.range(now - 10 * day, now + 20 * day, now: now)
        XCTAssertEqual(month.to, now, "a period under way ends now")
        XCTAssertFalse(month.cut)
        let all = WholeTripLogic.range(now - 2000 * day, now + day, now: now)
        XCTAssertTrue(all.cut)
        XCTAssertEqual(all.from, now - 365 * day)
        let leapYear = WholeTripLogic.range(now - 900 * day, now - 534 * day, now: now)
        XCTAssertFalse(leapYear.cut, "a leap year is 366 days, which the server takes")
        XCTAssertEqual(WholeTripLogic.asked(month), now - 70 * day, "a trip that began before the period may have ended in it")
        XCTAssertEqual(WholeTripLogic.asked(all), all.from)
        XCTAssertEqual(WholeTripLogic.asked(leapYear), leapYear.from, "never more than the server takes")
        let long = WholeTripLogic.range(now - 340 * day, now, now: now)
        XCTAssertEqual(WholeTripLogic.asked(long), now - 365 * day)
    }

    // MARK: The feed and the Trips choice

    private func at(_ s: String) -> Date { JSON.parseDate(s)! }

    private func day(_ s: String, items: Int = 0) throws -> ActivityDay {
        ActivityDay(day: at(s + "T00:00:00Z"), items: Array(try rows().drives.values.prefix(items)).map(ActivityItem.drive))
    }

    func testATripIsOnTheDayItEndedAboveThatDaysDrivesAndInNoCount() throws {
        let trips = try list().trips // they end on Jun 15, May 25, May 2 and Apr 12
        let feed = [try day("2026-06-15", items: 2), try day("2026-06-12", items: 1)]
        let out = ActivityLogic.days(feed, roadTrips: trips, until: at("2026-07-01T00:00:00Z"), calendar: utc)
        XCTAssertEqual(out.map(\.day), ["2026-06-15", "2026-06-12", "2026-05-25", "2026-05-02", "2026-04-12"].map { at($0 + "T00:00:00Z") })
        XCTAssertEqual(out.map { $0.trips.map(\.tripId) }, [["trip_drv_out_1"], [], ["trip_old_1"], ["trip_old_2"], ["trip_old_3"]])
        XCTAssertEqual(out.map(\.items.count), [2, 1, 0, 0, 0], "a trip is not a record")
    }

    func testATripThatRunsPastThePeriodIsOnItsLastDayInIt() throws {
        let trip = try XCTUnwrap(try list().trips.first)
        let out = ActivityLogic.days([], roadTrips: [trip], until: at("2026-06-14T00:00:00Z"), calendar: utc)
        XCTAssertEqual(out.map(\.day), [at("2026-06-13T00:00:00Z")])
    }

    func testRoadTripsAreAChoiceOnlyWhereTheyAreOnAndHaveNoDrivesOrCharges() throws {
        XCTAssertEqual(ActivityFilter.choices(roadTrips: false).map(\.label), ["All", "Drives", "Charges"])
        XCTAssertEqual(ActivityFilter.choices(roadTrips: true).map(\.label), ["All", "Drives", "Charges", "Trips"])
        let r = try Fixture.decode(ActivityResponse.self, "whole_trip_activity")
        XCTAssertTrue(ActivityLogic.days(r, filter: .trips, calendar: utc).isEmpty)
    }

    func testTheTotals() throws {
        let t = try trip()
        let tiles = WholeTripLogic.totals(t, cost: WholeTripLogic.cost(t, charges: try rows().charges), metric: false)
        XCTAssertEqual(tiles.map { "\($0.label): \($0.value) \($0.unit)".trimmingCharacters(in: .whitespaces) },
                       ["Distance: 516 mi", "Energy used: 215 kWh", "Efficiency: 2.40 mi/kWh", "Charging time: 10 h 20 min", "Charging cost: $55.44"])
        XCTAssertEqual(tiles[3].hint, "1 h 20 min fast charging")
        XCTAssertEqual(tiles[4].hint, "Includes $26.40 estimated. 1 charge has no price")
        XCTAssertEqual(WholeTripLogic.totals(t, cost: WholeTripLogic.cost(t, charges: nil), metric: true)[2].unit, "km/kWh")
    }

    func testCostIsNeverAFalseZero() {
        XCTAssertEqual(WholeTripLogic.cost(0, estimated: 0, unpriced: 0, currency: "USD").text, "$0.00", "a free day")
        XCTAssertNil(WholeTripLogic.cost(0, estimated: 0, unpriced: 1, currency: "USD").text)
        XCTAssertNil(WholeTripLogic.cost(0, estimated: 0, unpriced: 0, currency: "USD", otherCurrency: 2).text)
        XCTAssertNil(WholeTripLogic.cost(0, estimated: 0, unpriced: 0, currency: "USD", noEnergy: nil).text, "charges not loaded: it isn't known")
        XCTAssertFalse(WholeTripLogic.cost(12, estimated: 0, unpriced: 0, currency: "USD", noEnergy: nil).complete)
        XCTAssertEqual(WholeTripLogic.cost(12, estimated: 0, unpriced: 2, currency: "USD", otherCurrency: 1, noEnergy: 1).notes,
                       ["2 charges have no price", "1 charge is in another currency", "1 charge has no energy recorded, so no price"])
    }

    private func charge(_ id: String, kwh: Double, from: Double = 20, to: Double = 60, cost: Double = 0, source: String? = "unknown") -> ActivityCharge {
        ActivityCharge(id: id, vehicleId: "v", startedAt: .now, endedAt: .now, energyAddedKwh: kwh, startSocPct: from, endSocPct: to, maxPowerKw: 7, cost: cost,
                       currency: "USD", costSourceEffective: source, costSourceDerived: nil, estimatedCost: nil, estimatedCurrency: nil, kind: "ac", place: "away", network: nil)
    }

    func testAChargeWhoseEnergyWasLostHasAnUnknownCostUnlessSomeonePricedIt() {
        XCTAssertTrue(WholeTripLogic.costUnknown(charge("a", kwh: 0)))
        XCTAssertFalse(WholeTripLogic.costUnknown(charge("a", kwh: 0, source: "user")), "the person said it was free")
        XCTAssertFalse(WholeTripLogic.costUnknown(charge("a", kwh: 0, cost: 4)))
        XCTAssertFalse(WholeTripLogic.costUnknown(charge("a", kwh: 0, from: 31, to: 31)), "a failed plug-in has nothing to price")
        XCTAssertEqual(WholeTripLogic.unknownCosts(["a", "gone"], charges: ["a": charge("a", kwh: 0)]), 1)
        XCTAssertNil(WholeTripLogic.unknownCosts(["a"], charges: nil))
        XCTAssertEqual(WholeTripLogic.unknownCosts([], charges: nil), 0)
    }

    func testADaysFactsRowsAndTrouble() throws {
        let t = try trip(), r = try rows()
        XCTAssertEqual(WholeTripLogic.facts(t.days[0], metric: false), "249 mi · 104 kWh used · 2.39 mi/kWh · 42 min charging · 71% to 38%")
        XCTAssertEqual(WholeTripLogic.facts(t.days[2], metric: false), "")
        XCTAssertEqual(WholeTripLogic.items(t.days[0], drives: r.drives, charges: r.charges).map(\.id), ["drive:drv_out_1", "charge:chg_mid", "drive:drv_out_2"],
                       "in the order driven, the failed plug-ins left to Charging trouble")
        XCTAssertTrue(WholeTripLogic.hasFailedPlugIns(t.days[0], of: t, charges: r.charges))
        XCTAssertFalse(WholeTripLogic.hasFailedPlugIns(t.days[3], of: t, charges: r.charges))
        XCTAssertEqual(WholeTripLogic.title(t.trouble[0]), "At least 2 plug-ins failed")
        XCTAssertTrue(WholeTripLogic.worked(try XCTUnwrap(t.trouble[0].worked), calendar: utc).hasSuffix(", 66 kWh in 42 min."))
    }

    func testThePlanBesideADay() throws {
        let t = try trip()
        XCTAssertEqual(WholeTripLogic.plan(t.days[0]), .plans)
        XCTAssertEqual(WholeTripLogic.plan(t.days[3]), .line("No plan was saved for this day."))
        let c = WholeTripLogic.comparison(try XCTUnwrap(t.days[0].plans[0].comparison))
        let shown = PlanVsActualLogic.rows(c)
        XCTAssertFalse(shown.contains { $0.label == "Fast-charging stops" }, "the page counts stops by place, under What stood out")
        XCTAssertFalse(shown.flatMap(\.reasons).contains { $0.contains("extra fast-charge stop") })
        XCTAssertEqual(shown.first?.planned, "$24.00")
    }

    func testAnInsightWithADistanceIsWordedInTheReadersUnit() throws {
        let i = try trip().insights
        XCTAssertEqual(WholeTripLogic.text(i[1], metric: true), "Took a different route from the plan for about 50 km.")
        XCTAssertEqual(WholeTripLogic.text(i[0], metric: true), "Left with 71%; the plan had 85%.")
    }

    func testANameIsCutToWhatTheServerKeepsBetweenCharacters() {
        XCTAssertEqual(WholeTripLogic.clipped(String(repeating: "a", count: 90)).count, 80)
        let flags = String(repeating: "🇺🇸", count: 41)
        XCTAssertEqual(WholeTripLogic.clipped(flags), String(repeating: "🇺🇸", count: 40), "a flag is two parts and is never cut in half")
        XCTAssertEqual(WholeTripLogic.nameFailure(APIError.server(status: 404, message: "x")), "This trip has changed. Open it again from Activity.")
        XCTAssertEqual(WholeTripLogic.nameFailure(APIError.server(status: 400, message: "x")), "This name can't be used. Remove any special characters and save again.")
        XCTAssertEqual(WholeTripLogic.nameFailure(APIError.transport("x")), "The name wasn't saved. Try again in a moment.")
        for older in [403, 405, 501] {
            XCTAssertEqual(WholeTripLogic.nameFailure(APIError.server(status: older, message: "x")), "This server needs an update before the app can rename trips.")
        }
        XCTAssertEqual(WholeTripLogic.nameFailure(APIError.server(status: 403, message: APIError.termsRequiredMessage)), "The name wasn't saved. Try again in a moment.")
    }

    // MARK: Loading

    private final class Fake: WholeTripSource, RoadTripsSource, @unchecked Sendable {
        var trip: Result<WholeTrip, Error>
        var rows: Result<ActivityResponse, Error>
        var mapFails = false
        var refuses: Error?
        var kept = ""
        var list: Result<RoadTripList, Error> = .failure(APIError.transport("none"))
        private(set) var asked: [String] = []
        private(set) var rowReads = 0

        init(trip: Result<WholeTrip, Error>, rows: Result<ActivityResponse, Error>) { (self.trip, self.rows) = (trip, rows) }

        func wholeTrip(id: String, timeZone: String) async throws -> WholeTrip { try trip.get() }
        func tripActivity(since: Date, until: Date, vehicleID: String) async throws -> ActivityResponse { rowReads += 1; return try rows.get() }
        func renameTrip(id: String, name: String) async throws -> String {
            asked.append(name)
            if let refuses { throw refuses }
            return kept
        }
        func roadTrips(from: Date, to: Date, timeZone: String, vehicleID: String) async throws -> RoadTripList { try list.get() }
        func mapDrives(vehicleID: String) async throws -> [MapDrive] {
            if mapFails { throw APIError.server(status: 400, message: "no") }
            return ["drv_back_1", "someone_else", "drv_out_1"].enumerated().map { i, id in
                MapDrive(id: id, startedAt: Date(timeIntervalSince1970: id == "drv_out_1" ? 1 : 2), startLat: 41, startLon: -101, endLat: 42, endLon: -101.5, routePolyline: nil)
            }
        }
        func mapCharges(vehicleID: String) async throws -> [MapCharge] {
            [MapCharge(id: "chg_mid", startedAt: .now, lat: 42.5, lon: -101.8, maxPowerKW: 180, kind: "dcfc"),
             MapCharge(id: "chg_inn", startedAt: .now, lat: 0, lon: 0, maxPowerKW: 9, kind: "ac"),
             MapCharge(id: "other", startedAt: .now, lat: 42.5, lon: -101.8, maxPowerKW: 9, kind: "ac")]
        }
    }

    private func source() throws -> Fake {
        Fake(trip: .success(try trip()), rows: .success(try Fixture.decode(ActivityResponse.self, "whole_trip_activity")))
    }

    func testThePageLoadsTheTripItsRowsAndOnlyItsOwnRoutes() async throws {
        let model = WholeTripModel()
        await model.load(source: try source(), id: "trip_drv_out_1", calendar: utc)
        XCTAssertNotNil(model.trip)
        XCTAssertEqual(model.drives?.count, 5)
        XCTAssertEqual(model.routes?.map(\.id), ["drv_out_1", "drv_back_1"])
        XCTAssertEqual(model.routes?.map(\.way), [.out, .back])
        XCTAssertEqual(model.stops.map(\.id), ["chg_mid"], "a charge with no place has no mark")
        XCTAssertFalse(model.rowsFailed || model.mapFailed)
    }

    func testAFailedListOrMapLeavesTheTotals() async throws {
        let s = try source()
        s.rows = .failure(APIError.server(status: 503, message: "x"))
        s.mapFails = true
        let model = WholeTripModel()
        await model.load(source: s, id: "t", calendar: utc, retryAfter: .zero)
        XCTAssertNotNil(model.trip)
        XCTAssertTrue(model.rowsFailed && model.mapFailed)
        XCTAssertEqual(s.rowReads, 2, "a busy server is asked once more, not in a loop")
        XCTAssertNil(model.charges)
    }

    func testWhyATripCannotBeShown() async throws {
        for (error, want) in [(APIError.server(status: 404, message: "x"), WholeTripModel.Failure.missing),
                              (.server(status: 402, message: "outside_free_window"), .limit(.outsideFreeWindow)),
                              (.server(status: 500, message: "x"), .other)] {
            let s = try source()
            s.trip = .failure(error)
            let model = WholeTripModel()
            await model.load(source: s, id: "t", calendar: utc)
            XCTAssertEqual(model.phase, .failed(want))
        }
    }

    func testARenameShowsWhatTheServerKeptAndAnEmptyOneBringsTheDatesBack() async throws {
        let s = try source(), model = WholeTripModel()
        await model.load(source: s, id: "t", calendar: utc)
        s.kept = "North loop"
        try await model.rename(source: s, to: "North  loop")
        XCTAssertEqual(model.trip?.trip.shownName, "North loop")
        s.refuses = APIError.server(status: 403, message: "this action is not available from the iPhone app")
        do {
            try await model.rename(source: s, to: "South loop")
            XCTFail("an older server refuses it")
        } catch {}
        XCTAssertEqual(model.trip?.trip.shownName, "North loop", "a refused rename keeps the old title")
        s.refuses = nil
        s.kept = ""
        try await model.rename(source: s, to: "")
        XCTAssertNil(model.trip?.trip.shownName)
        XCTAssertEqual(s.asked, ["North  loop", "South loop", ""])
    }

    func testTheListKeepsWhatItShowsWhenAReadAgainFailsAndForgetsAnotherPeriods() async throws {
        let s = try source(), model = RoadTripsModel()
        s.list = .success(try list())
        let june = Period(containing: Date(timeIntervalSince1970: 1_781_000_000), calendar: utc), may = june.shifted(by: -1, calendar: utc)
        await model.load(source: s, vehicleID: "v", period: june, calendar: utc)
        XCTAssertEqual(model.list?.trips.map(\.tripId), ["trip_drv_out_1"], "the others had ended before June")
        s.list = .failure(APIError.transport("x"))
        await model.load(source: s, vehicleID: "v", period: june, force: true, calendar: utc)
        XCTAssertEqual(model.list?.trips.count, 1)
        XCTAssertFalse(model.failed, "it still shows June")
        await model.load(source: s, vehicleID: "v", period: may, calendar: utc)
        XCTAssertNil(model.list, "June's trips are not May's")
        XCTAssertTrue(model.failed, "and the Trips choice says so")
        s.list = .success(try list())
        await model.load(source: s, vehicleID: "v", period: may, calendar: utc)
        XCTAssertFalse(model.failed)
        XCTAssertEqual(model.list?.trips.map(\.tripId), ["trip_drv_out_1", "trip_old_1", "trip_old_2"], "the trip that began after May is the server's to leave out")
    }

    /// The screen shows only what is about its own period: another one is picked before its trips are asked for.
    func testTheTripsHeldAreAboutOnePeriodAndTruck() async throws {
        let s = try source(), model = RoadTripsModel()
        s.list = .success(try list())
        let june = Period(containing: Date(timeIntervalSince1970: 1_781_000_000), calendar: utc), may = june.shifted(by: -1, calendar: utc)
        XCTAssertFalse(model.isAbout(vehicleID: "v", period: june), "nothing is read yet")
        await model.load(source: s, vehicleID: "v", period: june, calendar: utc)
        XCTAssertTrue(model.isAbout(vehicleID: "v", period: june))
        XCTAssertFalse(model.isAbout(vehicleID: "v", period: may))
        XCTAssertFalse(model.isAbout(vehicleID: "w", period: june))
    }

    func testWithoutATruckThereAreNoTripsAndATruckListThatFailsIsSaid() async throws {
        let s = try source(), model = RoadTripsModel()
        s.list = .success(try list())
        let june = Period(containing: Date(timeIntervalSince1970: 1_781_000_000), calendar: utc)
        model.noVehicle(period: june, error: CancellationError())
        XCTAssertFalse(model.isAbout(vehicleID: nil, period: june), "a read given up says nothing")
        model.noVehicle(period: june, error: APIError.transport("x"))
        XCTAssertTrue(model.isAbout(vehicleID: nil, period: june) && model.failed)
        XCTAssertNil(model.list)
        model.noVehicle(period: june)
        XCTAssertFalse(model.failed)
        XCTAssertEqual(model.list?.trips.count, 0)
        await model.load(source: s, vehicleID: "v", period: june, calendar: utc)
        XCTAssertEqual(model.list?.trips.map(\.tripId), ["trip_drv_out_1"])
    }
}
