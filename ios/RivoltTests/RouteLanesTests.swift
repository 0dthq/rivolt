import CoreLocation
import MapLibre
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

    /// Home, work, lunch, work again, a far stop, home: the leg out of work starts where the first one ended, lunch's leg 10 m off.
    func testAStopVisitedTwiceKeepsEveryArrowOnItsLane() {
        func leg(_ way: String, _ pts: [(Double, Double)]) -> RouteSnap.Run {
            var coords: [C] = []
            for (a, b) in zip(pts, pts.dropFirst()) {
                coords += (0..<20).map { C(lat: a.0 + (b.0 - a.0) * Double($0) / 20, lon: a.1 + (b.1 - a.1) * Double($0) / 20) }
            }
            coords.append(C(lat: pts.last!.0, lon: pts.last!.1))
            return RouteSnap.Run(coords: coords, speeds: coords.map { _ in 30 }, way: way)
        }
        let home = (32.78, -96.806), work = (32.78, -96.8), spot = (32.78, -96.79989), lunch = (32.784, -96.79989), far = (32.78, -96.792)
        let runs = [leg("out", [home, work]), leg("out", [spot, lunch]), leg("out", [lunch, work]), leg("out", [work, far]),
                    leg("back", [far, (32.776, -96.799), home])]
        var d = RouteSnap.Drawing(pieces: [], routedGaps: [], gaps: [], start: runs[0].coords[0], end: runs[0].coords[0], hasSpeed: true, runs: runs)
        d.laned = true
        let laid = RouteLanes.lay(d, zoom: 15)
        XCTAssertFalse(laid.arrows.isEmpty)
        /// The nearest place to `c` on the stretch from `p` to `q`: a straight road keeps few points, so its ends can be far off.
        func nearest(_ c: C, _ p: C, _ q: C) -> C {
            let k = cos(c.lat * .pi / 180)
            let dx = (q.lon - p.lon) * k, dy = q.lat - p.lat, l2 = dx * dx + dy * dy
            let t = l2 > 0 ? max(0, min(1, ((c.lon - p.lon) * k * dx + (c.lat - p.lat) * dy) / l2)) : 0
            return C(lat: p.lat + (q.lat - p.lat) * t, lon: p.lon + (q.lon - p.lon) * t)
        }
        for a in laid.arrows {
            // On a lane of its way, and pointing the way that lane runs.
            let fits = zip(d.runs, laid.runs).contains { run, lane in
                run.way == a.way && zip(lane, lane.dropFirst()).contains { p, q in
                    let heading = atan2(q.lat - p.lat, (q.lon - p.lon) * cos(p.lat * .pi / 180)) * -180 / .pi
                    let off = abs((heading - a.turn).truncatingRemainder(dividingBy: 360))
                    return min(off, 360 - off) < 20 && points(a.at, nearest(a.at, p, q), zoom: 15) < 2
                }
            }
            XCTAssertTrue(fits, "\(a.way) \(a.at) \(a.turn)")
        }
    }

    /// Nothing is drawn across a gap the router did not fill, so no arrow stands in it.
    func testNoArrowStandsInAnUnfilledGap() {
        let lanes = [(way: "out", points: [CGPoint(x: 0, y: 0), CGPoint(x: 150, y: 0)]),
                     (way: "out", points: [CGPoint(x: 300, y: 0), CGPoint(x: 450, y: 0)])]
        let arrows = RouteLanes.arrows(lanes, avoid: [])
        XCTAssertFalse(arrows.isEmpty)
        for a in arrows { XCTAssertTrue(a.at.x <= 150 || a.at.x >= 300, "\(a.at)") }
    }

    /// Stairs north and east: every head lies along the straight it sits on.
    func testArrowsSitOnStraightStretchesOnly() {
        var at = (lat: 32.0, lon: -96.8), stairs = [C(lat: 32.0, lon: -96.8)]
        for step in 0..<10 {
            for _ in 0..<10 {
                if step % 2 == 0 { at.lat += 0.00012 } else { at.lon += 0.00014 }
                stairs.append(C(lat: at.lat, lon: at.lon))
            }
        }
        let runs = [RouteSnap.Run(coords: stairs, speeds: Array(repeating: 30, count: stairs.count), way: "out"),
                    RouteSnap.Run(coords: stairs.reversed(), speeds: Array(repeating: 30, count: stairs.count), way: "back")]
        var d = RouteSnap.Drawing(pieces: [], routedGaps: [], gaps: [], start: stairs.first, end: stairs.first, hasSpeed: true, runs: runs)
        d.laned = true
        let arrows = RouteLanes.lay(d, zoom: 15).arrows
        XCTAssertFalse(arrows.isEmpty)
        for a in arrows {
            // The stairs run north (-90), east (0), south (90) and west (180): a head on a straight points one of those ways.
            let off = abs(a.turn.remainder(dividingBy: 90))
            XCTAssertLessThan(off, 8, "\(a.turn)")
        }
    }

    func testTheTimePillKeepsOffTheParkedLabel() {
        var pins = RouteMapView.Pins(size: CGSize(width: 369, height: 250), start: CGPoint(x: 180, y: 120), end: CGPoint(x: 180, y: 120))
        // The label stands to the right of the pin, the side the pill takes first.
        let label = CGRect(x: 192, y: 112, width: 90, height: 18)
        pins.labels = [label]
        let items = PinPillsOverlay.items(size: pins.size, start: pins.start, end: pins.end, startTime: "8:00 AM", endTime: "8:48 AM", legend: false,
                                          obstacles: pins.kept([]))
        XCTAssertFalse(items.isEmpty)
        for item in items { XCTAssertFalse(item.spot.rect.intersects(label), "\(item.spot.rect)") }
    }

    /// The outline is one layer under all the lanes: drawn over the stretch before, it cuts the colour where two meet.
    @MainActor
    func testEveryOutlineLiesUnderEveryLane() throws {
        var d = trip(laned: true)
        d.runs = [d.runs[0], d.runs[1]].enumerated().map { i, r in
            RouteSnap.Run(coords: r.coords, speeds: r.coords.indices.map { Double(10 + $0 + i) }, way: r.way)
        }
        let style = ##"{"version":8,"sources":{},"layers":[{"id":"bg","type":"background","paint":{"background-color":"#ffffff"}}]}"##
        let coordinator = RouteMapView.Coordinator(drawing: d, onHealth: { _ in })
        let map = MLNMapView.displayOnly(styleJSON: style, watch: coordinator)
        map.overrideUserInterfaceStyle = .light
        let deadline = Date().addingTimeInterval(5)
        while map.style == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        map.frame = CGRect(x: 0, y: 0, width: 369, height: 250)
        map.layoutIfNeeded()
        let ids = try XCTUnwrap(map.style).layers.map(\.identifier)
        let casings = ids.indices.filter { ids[$0].contains("-run-casing-") }
        let lines = ids.indices.filter { ids[$0].contains("-run-") && !ids[$0].contains("casing") }
        XCTAssertEqual(casings.count, 2, "\(ids)")
        XCTAssertLessThan(try XCTUnwrap(casings.max()), try XCTUnwrap(lines.min()), "\(ids)")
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
