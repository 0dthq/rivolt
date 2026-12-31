import CoreLocation
import XCTest
@testable import Rivolt

/// Made-up places: one straight road driven out and back.
final class RouteLanesTests: XCTestCase {
    private typealias C = RouteSnap.Coord

    private func road(_ way: String, back: Bool) -> RouteSnap.Run {
        let pts = (0..<40).map { C(lat: 32.0 + Double(back ? 39 - $0 : $0) * 0.0005, lon: -96.8) }
        return RouteSnap.Run(coords: pts, speeds: Array(repeating: 30, count: pts.count), way: way)
    }

    private func trip(laned: Bool) -> RouteSnap.Drawing {
        let runs = [road("out", back: false), road("back", back: true)]
        var d = RouteSnap.Drawing(pieces: runs.map { RouteSnap.Piece(coords: $0.coords, speed: .to50, way: $0.way) }, routedGaps: [], gaps: [],
                                  start: runs[0].coords.first, end: runs[1].coords.last, hasSpeed: true, runs: runs)
        d.laned = laned
        return d
    }

    /// Screen points between two places at `zoom` (512 pt tiles).
    private func points(_ a: C, _ b: C, zoom: Double) -> Double {
        let metersPerPoint = 40_075_017 * cos(32 * Double.pi / 180) / (512 * pow(2, zoom))
        return CLLocation(latitude: a.lat, longitude: a.lon).distance(from: CLLocation(latitude: b.lat, longitude: b.lon)) / metersPerPoint
    }

    func testTheWayThereAndTheWayBackAreTwoLanesEachOnItsRight() throws {
        let laid = RouteLanes.lay(trip(laned: true), zoom: 15)
        XCTAssertEqual(laid.runs.count, 2)
        XCTAssertEqual(laid.pieces.count, 2)
        let mid = 32.0 + 19.5 * 0.0005
        let out = try XCTUnwrap(laid.runs[0].min { abs($0.lat - mid) < abs($1.lat - mid) })
        let back = try XCTUnwrap(laid.runs[1].min { abs($0.lat - mid) < abs($1.lat - mid) })
        // Northbound keeps east of the road, southbound west, 3.25 pt each.
        XCTAssertGreaterThan(out.lon, -96.8)
        XCTAssertLessThan(back.lon, -96.8)
        XCTAssertEqual(points(out, C(lat: out.lat, lon: -96.8), zoom: 15), 3.25, accuracy: 0.3)
        XCTAssertEqual(points(back, C(lat: back.lat, lon: -96.8), zoom: 15), 3.25, accuracy: 0.3)
        // The lanes join where the truck turned round: no hole at the far end.
        XCTAssertLessThan(points(try XCTUnwrap(laid.runs[0].last), try XCTUnwrap(laid.runs[1].first), zoom: 15), 1)
    }

    func testArrowsRunAlongBothWaysAndClearOfThePins() throws {
        let d = trip(laned: true)
        let arrows = RouteLanes.lay(d, zoom: 15).arrows
        XCTAssertEqual(arrows.filter { $0.way == "out" }.count, 3)
        XCTAssertEqual(arrows.filter { $0.way == "back" }.count, 3)
        // North is -90 degrees clockwise from east, south +90.
        for a in arrows { XCTAssertEqual(a.turn, a.way == "out" ? -90 : 90, accuracy: 5) }
        for a in arrows { XCTAssertGreaterThanOrEqual(points(a.at, try XCTUnwrap(d.start), zoom: 15), 27) }
    }

    func testALabelStandsOffTheLine() {
        // A line running to the right of the dot: the label goes to the other side.
        let dot = CGPoint(x: 200, y: 200)
        let east = [[dot, CGPoint(x: 350, y: 200)]]
        let put = RouteLanes.places([(at: dot, width: 90)], dots: [dot], lines: east, view: nil)
        XCTAssertEqual(put.map(\.anchor), ["right"])
        // At the map's left edge there is no room on the left: above comes next.
        let edge = RouteLanes.places([(at: dot, width: 90)], dots: [dot], lines: east, view: CGRect(x: 180, y: 0, width: 300, height: 400))
        XCTAssertNotEqual(edge[0].anchor, "right")
        XCTAssertTrue(CGRect(x: 180, y: 0, width: 300, height: 400).contains(edge[0].frame))
        XCTAssertFalse(PinPills.touches(east[0], edge[0].frame))
        // Two labels on one spot never lie over each other.
        let two = RouteLanes.places([(at: dot, width: 90), (at: dot, width: 90)], dots: [dot], lines: [], view: nil)
        XCTAssertFalse(two[0].frame.intersects(two[1].frame))
    }

    func testASingleDriveIsDrawnWhereItWasRecorded() {
        let d = trip(laned: false)
        let laid = RouteLanes.lay(d, zoom: 15)
        XCTAssertEqual(laid.runs, d.runs.map(\.coords))
        XCTAssertTrue(laid.arrows.isEmpty)
    }

    // The cases of web/src/lib/legWays.test.ts.
    func testWhichWayEachLegGoes() {
        let home = (lat: 30.0, lon: -97.0)
        func ways(_ lats: [Double], from: (lat: Double, lon: Double) = (30, -97)) -> [String] {
            WayLanes.legWays(start: from, ends: lats.map { ($0, $0 == 0 ? 0 : -97) })
        }
        XCTAssertEqual(ways([30.2, 30.5, 30]), ["out", "out", "back"])
        XCTAssertEqual(ways([30.1, 30, 30.3, 30]), [])
        XCTAssertEqual(ways([30.3, 30, 30.1, 30]), [])
        XCTAssertEqual(ways([30.5, 30.2, 0, 30], from: home), ["out", "back", "back", "back"])
    }
}
