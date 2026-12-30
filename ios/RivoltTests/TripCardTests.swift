import XCTest
@testable import Rivolt

/// The whole trip's share image: it holds exactly what the choices say (the web's lib/wholeTripCard.test.ts), whatever else is at hand.
@MainActor
final class TripCardTests: XCTestCase {
    private let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private func trip(name: String? = "North loop") throws -> WholeTrip {
        var t = try Fixture.decode(WholeTrip.self, "whole_trip")
        t.trip.name = name
        return t
    }
    private func extras() throws -> TripCardExtras { try Fixture.decode(TripCardExtras.self, "whole_trip_card") }

    private func model(_ t: WholeTrip, _ parts: ShareParts, metric: Bool = false) throws -> TripReceiptModel {
        let cost = WholeTripLogic.cost(t, charges: nil)
        return TripCardLogic.model(t, vehicle: "R1T", metric: metric, parts: parts, extras: try extras(), cost: cost, calendar: utc)
    }

    func testPrivateCarriesNoNamePlaceMapOrCostEvenWhenTheyAreAtHand() throws {
        let m = try model(trip(), .priv)
        XCTAssertEqual(m.title, "Jun 12 to Jun 15")
        XCTAssertNil(m.map)
        XCTAssertNil(m.cost)
        XCTAssertEqual(m.lines.filter { $0.title.hasPrefix("DAY") }.map(\.title), ["DAY 1", "DAY 2", "DAY 4"], "a day without a drive has no line")
        XCTAssertEqual(m, try model(trip(name: nil), .priv), "the name changes nothing on a private image")
    }

    /// All 32 mixes: a part that is off is nowhere in the text or the map, and one that is on is there.
    func testEveryMixShowsItsPartsAndNothingElse() throws {
        let t = try trip()
        let cost = try XCTUnwrap(WholeTripLogic.cost(t, charges: nil).text)
        let planNames = t.days.flatMap(\.plans).map(\.name)
        XCTAssertFalse(planNames.isEmpty)
        for bits in 0..<32 {
            let p = ShareParts(name: bits & 1 > 0, places: bits & 2 > 0, map: bits & 4 > 0, exact: bits & 8 > 0, cost: bits & 16 > 0)
            let m = try model(t, p)
            XCTAssertEqual(m.text.contains("North loop"), p.name, "\(p)")
            for place in ["Pine Hollow", "Lake Foo", "Example Plaza"] { XCTAssertEqual(m.text.contains(place), p.places, "\(place) \(p)") }
            XCTAssertEqual(m.map, p.map ? try extras().segments : nil, "\(p)")
            XCTAssertEqual(m.text.contains(cost), p.cost, "\(p)")
            XCTAssertEqual(m.lines.contains { $0.right == "249 mi" }, p.exact, "\(p)")
            XCTAssertEqual(m.lines.contains { $0.right == "250 mi" }, !p.exact, "\(p)")
            for plan in planNames { XCTAssertFalse(m.text.contains(plan), "a plan's name is never on it: \(p)") }
            XCTAssertTrue(m.text.contains("Jun 12 to Jun 15"), "the dates are always there, and the sentence says so")

            let says = TripCardLogic.says(p)
            XCTAssertTrue(says.contains("the dates"))
            XCTAssertEqual(says.contains("name,") || says.contains(" name and"), p.name, says)
            XCTAssertEqual(says.contains("start and furthest town"), p.places, says)
            XCTAssertEqual(says.contains("The map leaves out"), p.map, says)
            XCTAssertEqual(says.contains("rounded"), !p.exact, says)
            XCTAssertEqual(says.contains("charging cost"), p.cost, says)
            XCTAssertEqual(says.contains("No places"), !p.places && !p.name, says)
        }
    }

    func testARoundedTotalIsTheDaysAsShown() throws {
        for metric in [false, true] {
            let m = try model(trip(), .priv, metric: metric)
            let days = m.lines.filter { $0.title.hasPrefix("DAY") }.compactMap { Int($0.right.split(separator: " ")[0].replacingOccurrences(of: ",", with: "")) }
            XCTAssertEqual(m.big.0, "\(days.reduce(0, +)) \(metric ? "km" : "mi")")
            XCTAssertEqual(m.big.1, "4 days")
        }
    }

    /// People compare the image with the page, so with exact figures both say the same distance, even where the days add up to another.
    func testAnExactTotalIsTheOneOnThePage() throws {
        var json = try XCTUnwrap(JSONSerialization.jsonObject(with: Fixture.data("whole_trip")) as? [String: Any])
        var own = try XCTUnwrap(json["trip"] as? [String: Any])
        own["miles"] = 514.6 // the days shown add up to 516
        json["trip"] = own
        let t = try JSON.decoder().decode(WholeTrip.self, from: JSONSerialization.data(withJSONObject: json))
        for metric in [false, true] {
            let tile = try XCTUnwrap(WholeTripLogic.totals(t, cost: WholeTripLogic.cost(t, charges: nil), metric: metric).first { $0.id == "distance" })
            XCTAssertEqual(try model(t, .full, metric: metric).big.0, "\(tile.value) \(metric ? "km" : "mi")")
        }
        XCTAssertEqual(try model(t, .full).big.0, "515 mi")
        XCTAssertEqual(try model(t, .priv).big.0, "520 mi", "250 + 10 + 260")
    }

    func testOnlyAConfirmedPlanIsCompared() throws {
        XCTAssertEqual(try model(trip(name: nil), .priv).sub, "Planned and actual")
        XCTAssertTrue(try model(trip(), .priv).lines.contains { $0.title == "Arrival charge" })
        var json = try XCTUnwrap(String(data: try Fixture.data("whole_trip"), encoding: .utf8))
        json = json.replacingOccurrences(of: "\"linked\"", with: "\"suggested\"")
        let guessed = try JSON.decoder().decode(WholeTrip.self, from: Data(json.utf8))
        let m = try model(guessed, .priv)
        XCTAssertEqual(m.sub, "Distance by day")
        XCTAssertFalse(m.lines.contains { $0.sub == "Planned" })
    }

    /// A day without a plan has its heading and its chargers, no remark about the plan it doesn't have.
    func testADayWithoutAPlanSaysNothingAboutIt() throws {
        let t = try trip()
        XCTAssertTrue(t.days.contains { $0.planStatus == "none" && $0.miles > 0 } && t.days.contains { $0.planStatus != "none" }, "a trip with both kinds of day")
        for parts in [ShareParts.priv, .full] { XCTAssertFalse(try model(t, parts).lines.contains { "\($0.title) \($0.sub)".localizedCaseInsensitiveContains("no plan") }) }
    }

    func testPlacesGoWithTheirDay() throws {
        let m = try model(trip(), ShareParts(places: true))
        XCTAssertEqual(m.lines.first?.sub, "Pine Hollow area to Lake Foo area")
        XCTAssertEqual(m.lines.filter { $0.title == "Charged at" }.map(\.sub), ["Example Plaza", "Lake Foo area", "Example Plaza"])
    }

    /// The sentence and the switches follow what the server really sent.
    func testWhatIsMissingIsNotPromised() throws {
        let has = ShareParts(name: false, places: true, map: true, exact: true, cost: true)
        let none = try JSON.decoder().decode(TripCardExtras.self, from: Data(#"{"version":1,"start":"","end":"","stops":[],"segments":[]}"#.utf8))
        let shown = TripCardLogic.shown(.full, has: has, extras: none)
        XCTAssertEqual(shown, ShareParts(exact: true, cost: true))
        XCTAssertEqual(TripCardLogic.missing(.full, shown: shown), "places and map")
        XCTAssertEqual(TripCardLogic.missing(.full, shown: TripCardLogic.shown(.full, has: has, extras: try extras())), "")
        XCTAssertEqual(TripCardLogic.missing(.priv, shown: .priv), "")
    }

    func testTheFileNameSaysNoPlaceDateOrName() { XCTAssertEqual(TripCardLogic.fileName, "rivolt-trip.png") }

    func testAThereAndBackNamesItsTwoLines() throws {
        let t = try trip()
        var e = try extras()
        e.ways = ["out", "back"]
        var parts = ShareParts.priv
        parts.map = true
        let m = TripCardLogic.model(t, vehicle: "R1T", metric: false, parts: parts, extras: e, cost: WholeTripLogic.cost(t, charges: nil), calendar: utc)
        XCTAssertEqual(m.ways, .init(tags: ["out", "back"], out: "There · Jun 12", back: "Back · Jun 15"))
        XCTAssertNil(try model(t, parts).ways, "a server that names no ways draws one line")
        XCTAssertEqual(WholeTripLogic.wayDays(t, "out"), "Jun 12", "a day with no drive that way is not counted")
        let json = String(decoding: try Fixture.data("whole_trip"), as: UTF8.self)
            .replacingOccurrences(of: #""drv_there": "local""#, with: #""drv_there": "out""#)
        XCTAssertEqual(WholeTripLogic.wayDays(try JSON.decoder().decode(WholeTrip.self, from: Data(json.utf8)), "out"), "Jun 12-13")
        // Each lane sits to the right of its travel, so the two ways over one road part; arrows only on a line long enough.
        let road = [CGPoint(x: 0, y: 0), CGPoint(x: 100, y: 0), CGPoint(x: 200, y: 0)]
        let there = WayLanes.lane(road, offset: 6), back = WayLanes.lane(road.reversed(), offset: 6)
        XCTAssertEqual(there.map(\.y), [6, 6, 6])
        XCTAssertEqual(back.map(\.y), [-6, -6, -6])
        XCTAssertFalse(WayLanes.arrows(there).isEmpty)
        XCTAssertTrue(WayLanes.arrows([.zero, CGPoint(x: 40, y: 0)]).isEmpty)
        // Out and straight back: every point stays finite and a lane's width from the road.
        for q in WayLanes.lane([.zero, CGPoint(x: 100, y: 0), .zero], offset: 6) { XCTAssertEqual(abs(q.y), 6, accuracy: 0.001) }
    }
}
