import XCTest
@testable import Rivolt

/// A charge the server raised, a stop that isn't reached, and why a plan doesn't get there: the web's words (web/src/plan/corrected.ts, unreachable.ts).
final class RaisedChargeTests: XCTestCase {
    private func plan(stop: String = "", adjustment: String = "") throws -> TripPlan {
        let json = """
        {"Status":"SUCCESS","Routes":[{"DestinationReached":true,"TotalChargingDurationSec":1500,"Waypoints":[
        {"WaypointType":"origin","Name":"Start"},
        {"WaypointType":"charger","Name":"Sample Store (Pine Hollow, CO) [Example Charging]","MaxPowerKW":200,"ChargeDurationSec":1500,"ArrivalSoC":31\(stop)},
        {"WaypointType":"destination","Name":""}]}],"weather_adjustment":{"legs":[{"multiplier":1.1},{"multiplier":1.1}]\(adjustment)}}
        """
        return try JSON.decoder().decode(TripPlan.self, from: Data(json.utf8))
    }

    private func raised(_ to: Double, from: Double, _ cause: String = "cold", limit: Double? = nil) throws -> String? {
        let p = try plan(stop: #","DepartureSoC":\#(to),"PlannedDepartureSoC":\#(from),"ChargeLonger":"\#(cause)""#, adjustment: limit.map { #","charge_limit_pct":\#($0)"# } ?? "")
        return TripPlanLogic.raisedLine(try XCTUnwrap(p.best?.chargingStops.first), limit: p.weatherAdjustment?.chargeLimitPct)
    }

    func testARaisedChargeSaysWhatWhyAndTheLimitToSetFirst() throws {
        XCTAssertEqual(try raised(74, from: 62), "Charge to 74% instead of 62%: cold")
        XCTAssertEqual(try raised(74, from: 62, "setup"), "Charge to 74% instead of 62%: your truck's setup")
        XCTAssertEqual(try raised(74, from: 62, "something new"), "Charge to 74% instead of 62%: the weather")
        XCTAssertEqual(try raised(90, from: 76, "rain", limit: 80), "Charge to 90% instead of 76%: rain. The last part, over 80%, takes much longer. Set the truck's charge limit to 90% first")
        XCTAssertEqual(try raised(74, from: 62, limit: 80), "Charge to 74% instead of 62%: cold", "the limit is high enough")
        XCTAssertNil(try raised(62.3, from: 62), "the same figure on screen is no raise")
    }

    func testTheMinutesAndTheArrivalAreTheLeastTheyCouldBe() throws {
        let up = try XCTUnwrap(try plan(stop: #","DepartureSoC":74,"PlannedDepartureSoC":62,"ChargeLonger":"cold""#).best)
        XCTAssertEqual(TripPlanLogic.stopDetail(up.chargingStops[0]), "Fast · 200 kW · 25 min or more · 31% to 74%")
        XCTAssertEqual(PlanRouteLogic.stopLabel(up.chargingStops[0]), "to 74% · 25 min or more")
        XCTAssertEqual(TripPlanLogic.summary(up, metric: false), "25 min or more charging")
        XCTAssertTrue(TripPlanLogic.chargesLonger(up))
        let slow = try XCTUnwrap(try plan(stop: #","DepartureSoC":62,"ChargeLonger":"headwind""#).best)
        XCTAssertEqual(TripPlanLogic.stopDetail(slow.chargingStops[0]), "Fast · 200 kW · 25 min, longer into this headwind · 31% to 62%")
        let plain = try XCTUnwrap(try plan(stop: #","DepartureSoC":62"#).best)
        XCTAssertEqual(TripPlanLogic.stopDetail(plain.chargingStops[0]), "Fast · 200 kW · 25 min · 31% to 62%")
        XCTAssertFalse(TripPlanLogic.chargesLonger(plain))
        XCTAssertNil(TripPlanLogic.raisedLine(plain.chargingStops[0], limit: 50))
    }

    func testAStopThatIsNotReachedHasNoFigures() throws {
        let s = try XCTUnwrap(try plan(stop: #","DepartureSoC":62,"NotReached":true"#).best?.chargingStops.first)
        XCTAssertEqual(TripPlanLogic.stopDetail(s), "Fast · 200 kW · Not reached")
        XCTAssertEqual(PlanRouteLogic.stopLabel(s), "not reached")
    }

    func testWhyAPlanDoesNotGetThereAndWhatHelps() throws {
        func line(_ u: String, to destination: String? = nil) throws -> String? {
            let p = try plan(adjustment: #","unreachable":{\#(u)}"#)
            return TripPlanLogic.unreachableLine(try XCTUnwrap(p.best), p.weatherAdjustment, destination: destination)
        }
        XCTAssertEqual(try line(#""waypoint":1,"cause":"cold","leave_with":88"#), "In this cold you wouldn't reach Sample Store. Leave with 88%.")
        XCTAssertEqual(try line(#""waypoint":2,"cause":"snow","add_stop":true"#, to: "Pine Hollow, Colorado"), "In this snow you wouldn't reach Pine Hollow. Add a stop.")
        XCTAssertEqual(try line(#""waypoint":2,"cause":"setup""#), "With your truck's setup you wouldn't reach your destination. Leave with more charge or add a stop.")
        XCTAssertNil(try line(#""waypoint":9,"cause":"cold""#), "a place the route doesn't have")
        let fine = try plan()
        XCTAssertNil(TripPlanLogic.unreachableLine(try XCTUnwrap(fine.best), fine.weatherAdjustment, destination: nil))
    }

    func testAPlaceIsNotCutInsideItsBrackets() {
        XCTAssertEqual(TripPlanLogic.placeOnly("Sample Store (Pine Hollow, CO) [Example Charging]"), "Sample Store")
        XCTAssertEqual(TripPlanLogic.placeOnly("Sample Fast Charge, Pine Hollow"), "Sample Fast Charge")
        XCTAssertEqual(TripPlanLogic.placeOnly("[Example Charging]"), "[Example Charging]", "never nothing where there is a name")
        XCTAssertEqual(TripPlanLogic.placeOnly(nil), "")
    }
}
