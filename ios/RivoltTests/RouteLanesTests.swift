import CoreLocation
import UIKit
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

    /// A made-up trip on public streets, on the page's small map (369 by 250 pt): the drawn label, outline and all, leaves a few points
    /// between itself and both lanes' painted edges.
    func testTheParkedLabelKeepsClearOfBothLanesOnThePagesMap() throws {
        let out = [(44.56719, -123.29072), (44.56743, -123.29078), (44.56739, -123.29099), (44.56679, -123.29099), (44.56679, -123.28971),
                   (44.57173, -123.28976), (44.57178, -123.27902), (44.57131, -123.27514), (44.57012, -123.27474), (44.56686, -123.262),
                   (44.56750, -123.2619), (44.56797, -123.26204), (44.56892, -123.2658), (44.5708, -123.26488), (44.57965, -123.25997),
                   (44.57983, -123.26085), (44.58020, -123.25995), (44.58883, -123.2549), (44.58889, -123.24973), (44.589, -123.24973)]
        let back = [(44.589, -123.24973), (44.58889, -123.24973), (44.58883, -123.2549), (44.58015, -123.25969), (44.57964, -123.26085),
                    (44.57952, -123.27471), (44.57879, -123.27553), (44.57861, -123.27617), (44.57868, -123.28306), (44.5728, -123.28339),
                    (44.57177, -123.28336), (44.57173, -123.28976), (44.56679, -123.28971), (44.56679, -123.29071), (44.56719, -123.29072)]
        let legs = [(out, "out"), (back, "back")].map { leg, way in RouteSnap.Piece(coords: leg.map { C(lat: $0.0, lon: $0.1) }, speed: .to50, way: way) }
        var d = RouteSnap.Drawing(pieces: legs, routedGaps: [], gaps: [], start: legs[0].coords.first, end: legs[1].coords.last, hasSpeed: true, runs: [])
        d.laned = true
        let parked = try XCTUnwrap(legs[0].coords.last)
        d.legTags = [RouteSnap.Drawing.LegTag(coord: parked, text: "Parked 33 min")]

        // The camera the page sets: the route fitted inside 24 pt at the top and sides and 32 at the bottom.
        func world(_ c: C) -> CGPoint {
            let lat = c.lat * .pi / 180
            return CGPoint(x: (c.lon + 180) / 360 * 512, y: (0.5 - log(tan(.pi / 4 + lat / 2)) / (2 * .pi)) * 512)
        }
        let all = d.allCoords.map(world)
        let xs = all.map(\.x), ys = all.map(\.y)
        let scale = min((369 - 48) / (xs.max()! - xs.min()!), (250 - 56) / (ys.max()! - ys.min()!))
        let zoom = log2(scale)
        let left = (xs.max()! + xs.min()!) / 2 * scale - 369 / 2, top = (ys.max()! + ys.min()!) / 2 * scale - (24 + 194 / 2)
        func screen(_ c: C) -> CGPoint { CGPoint(x: world(c).x * scale - left, y: world(c).y * scale - top) }
        func coord(_ x: Double, _ y: Double) -> C {
            let wx = (x + left) / scale, wy = (y + top) / scale
            return C(lat: (2 * atan(exp((0.5 - wy / 512) * 2 * .pi)) - .pi / 2) * 180 / .pi, lon: wx / 512 * 360 - 180)
        }

        let laid = RouteLanes.lay(d, zoom: zoom, view: (coord(0, 0), coord(369, 250)))
        let off = try XCTUnwrap(laid.tags.first)
        // The text as MapLibre draws it: 11 pt, its top left corner at the offset from the dot, a 2 pt outline round it.
        let size = ("Parked 33 min" as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 11, weight: .medium)])
        let at = screen(parked)
        let drawn = CGRect(x: at.x + off.dx, y: at.y + off.dy, width: size.width, height: 13.2).insetBy(dx: -2, dy: -2)
        XCTAssertTrue(CGRect(x: 0, y: 0, width: 369, height: 250).contains(drawn), "\(drawn)")
        // A lane is painted 3.2 pt to each side of its middle; 2 pt more is the gap.
        let keep = drawn.insetBy(dx: -5.2, dy: -5.2)
        for lane in laid.pieces.map({ $0.map(screen) }) {
            XCTAssertFalse(PinPills.touches(lane, keep.insetBy(dx: 3, dy: 3)), "\(drawn) is on a lane")
        }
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
