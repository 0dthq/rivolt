import XCTest
@testable import Rivolt

final class LiveDrivingTests: XCTestCase {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        d.dateDecodingStrategy = .iso8601
        return try d.decode(type, from: Data(json.utf8))
    }

    func testADriveOnRecordIsNotADriveOverACharge() {
        XCTAssertTrue(LiveDrivingLogic.isDriving(kind: .driving, hasDrive: false))
        XCTAssertTrue(LiveDrivingLogic.isDriving(kind: .parked, hasDrive: true))
        XCTAssertFalse(LiveDrivingLogic.isDriving(kind: .charging, hasDrive: true))
        XCTAssertFalse(LiveDrivingLogic.isDriving(kind: .parked, hasDrive: false))
    }

    func testTheDriveReadCarriesItsCostAndPieces() throws {
        let d = try decode(LiveDrive.self, #"{"distance_mi":10,"estimated_cost":0.41,"estimated_currency":"USD","efficiency":{"mi":{"size":2,"values":[2.4,null,3.9]}}}"#)
        XCTAssertEqual(d.estimatedCost, 0.41)
        XCTAssertEqual(LiveDrivingLogic.pieces(d, metric: false)?.values, [2.4, nil, 3.9])
        XCTAssertNil(LiveDrivingLogic.pieces(d, metric: true))
        // One piece is no chart, and an extra that cannot be read keeps the drive.
        XCTAssertNil(LiveDrivingLogic.pieces(try decode(LiveDrive.self, #"{"efficiency":{"mi":{"size":2,"values":[2.4]}}}"#), metric: false))
        XCTAssertEqual(try decode(LiveDrive.self, #"{"distance_mi":10,"efficiency":[1],"estimated_cost":"x"}"#).distanceMi, 10)
    }

    func testTheDestinationCarriesItsNextStopAndArrival() throws {
        let d = try decode(LiveDestination.self, #"{"name":"Depot","lat":40,"lon":-100,"eta":"2026-12-31T10:00:00Z","next_stop":{"name":"Charger","miles":6.1},"arrival":{"low_pct":40,"high_pct":56}}"#)
        XCTAssertEqual(LiveDrivingLogic.arrival(d.arrival), "40 to 56%")
        XCTAssertEqual(LiveDrivingLogic.arrival(.init(lowPct: 58, highPct: 58)), "58%")
        XCTAssertEqual(LiveDrivingLogic.nextStop(d.nextStop, metric: false), "Next stop: Charger, 6.1 mi")
        XCTAssertEqual(LiveDrivingLogic.nextStop(d.nextStop, metric: true), "Next stop: Charger, 9.8 km")
        XCTAssertEqual(LiveDrivingLogic.nextStop(.init(name: "Charger"), metric: false), "Next stop: Charger")
        XCTAssertNil(LiveDrivingLogic.nextStop(nil, metric: false))
    }

    func testOnlyWhatTheTruckAndTheDriveSentIsShown() throws {
        var s = try Fixture.decode(VehicleState.self, "state")
        s.packTempAvgC = nil
        s.trailerState = nil
        s.driveMode = nil
        s.headingDeg = nil
        s.altitudeM = nil
        s.activeDriverName = nil
        XCTAssertEqual(LiveDrivingLogic.facts(s, drive: nil), [])
        XCTAssertNil(LiveDrivingLogic.also(s, metric: false))
        s.packTempAvgC = 27
        s.trailerState = "present"
        XCTAssertEqual(LiveDrivingLogic.facts(s, drive: LiveDrive(estimatedCost: 0.41, estimatedCurrency: "USD")).map(\.label), ["Cost so far", "Battery temperature", "Trailer"])
        XCTAssertEqual(LiveDrivingLogic.facts(s, drive: LiveDrive(avgSpeedMph: 40)).last?.label, "Average speed")
        s.driveMode = "everyday"
        s.headingDeg = 45
        s.altitudeM = 240
        XCTAssertEqual(LiveDrivingLogic.also(s, metric: false), "All-Purpose · Heading NE · 45° · Altitude 787 ft")
    }

    func testTheTruckEndsTheTrail() {
        let rows = [DriveSample(at: Date(), lat: 40, lon: -100, speedMph: 1, shiftState: "D", locationFixAt: nil),
                    DriveSample(at: Date(), lat: 0, lon: 0, speedMph: 1, shiftState: "D", locationFixAt: nil)]
        XCTAssertEqual(LiveDrivingLogic.trail(rows, truck: (40.1, -100.1)), [.init(lat: 40, lon: -100), .init(lat: 40.1, lon: -100.1)])
        XCTAssertEqual(LiveDrivingLogic.trail([], truck: nil), [])
    }

    func testTheMapFramesTheWayAheadNearTheEnd() {
        let trail: [DriveRoute.Point] = [.init(lat: 1, lon: 1), .init(lat: 2, lon: 2)]
        let pin = DriveRoute.Point(lat: 4, lon: 4), route: [DriveRoute.Point] = [.init(lat: 3, lon: 3)]
        XCTAssertEqual(LiveDriveMap.framed(trail: trail, route: route, pin: nil, nearEnd: false), trail)
        XCTAssertEqual(LiveDriveMap.framed(trail: trail, route: route, pin: pin, nearEnd: false), trail + route + [pin])
        XCTAssertEqual(LiveDriveMap.framed(trail: trail, route: route, pin: pin, nearEnd: true), [trail[1]] + route + [pin])
        XCTAssertTrue(LiveDrivingLogic.nearEnd(milesLeft: 3, driven: 10))
        XCTAssertFalse(LiveDrivingLogic.nearEnd(milesLeft: 30, driven: 10))
        XCTAssertFalse(LiveDrivingLogic.nearEnd(milesLeft: nil, driven: 10))
    }

    func testAPieceOfOneHasNoNumberInTheTitle() {
        XCTAssertEqual(LiveDrivingLogic.efficiencyTitle(size: 1, metric: false), "Efficiency every mile, mi/kWh")
        XCTAssertEqual(LiveDrivingLogic.efficiencyTitle(size: 1, metric: true), "Efficiency every km, km/kWh")
        XCTAssertEqual(LiveDrivingLogic.efficiencyTitle(size: 2, metric: false), "Efficiency every 2 miles, mi/kWh")
    }
}
