import XCTest
@testable import Rivolt

/// Made-up roads: metres east and north of a made-up spot, a point about every 100 m (the web's map/loopSplit.test.ts).
final class LoopSplitTests: XCTestCase {
    private typealias C = RouteSnap.Coord

    private func at(_ x: Double, _ y: Double) -> C { C(lat: 32 + y / 111_195, lon: -96 + x / (111_195 * cos(32 * Double.pi / 180))) }

    private func from0(_ corners: [(Double, Double)]) -> [C] {
        let all = [(0.0, 0.0)] + corners
        return [at(0, 0)] + zip(all, all.dropFirst()).flatMap { a, b -> [C] in
            let n = max(1, Int((hypot(b.0 - a.0, b.1 - a.1) / 100).rounded()))
            return (1...n).map { at(a.0 + (b.0 - a.0) * Double($0) / Double(n), a.1 + (b.1 - a.1) * Double($0) / Double(n)) }
        }
    }

    func testAnOutAndBackOnOneRoadSplitsWhereItTurned() throws {
        let pts = from0([(0, 2000), (1500, 2000), (0, 2000), (0, 0)])
        let turn = try XCTUnwrap(LoopSplit.split(pts)?.turn)
        XCTAssertEqual(pts[turn], at(1500, 2000))
    }

    func testALoopWithNoSharedRoadHasNoTurn() {
        XCTAssertEqual(LoopSplit.split(from0([(0, 1000), (1000, 1000), (1000, 0), (0, 0)])), LoopSplit.Split(turn: nil))
    }

    func testADriveWithNoFixAroundItsTurnSplitsAtTheFarthestRecordedPoint() throws {
        let pts = from0([(4000, 0), (0, 0)]).filter { $0.lon < at(3000, 0).lon }
        let turn = try XCTUnwrap(LoopSplit.split(pts)?.turn)
        XCTAssertEqual(pts[turn].lon, at(2900, 0).lon, accuracy: 0.00005)
    }

    func testOfTwoPointsAboutAsFarTheTurnIsTheOneWithTheMostRoadShared() throws {
        // Out 2 km, a small block at the far end, and back: the block's corners are all about as far as its end.
        let pts = from0([(2000, 0), (2000, 100), (1900, 100), (1900, 0), (0, 0)])
        let turn = try XCTUnwrap(LoopSplit.split(pts)?.turn)
        XCTAssertGreaterThan(pts[turn].lon, at(1850, 0).lon)
    }

    func testADriveThatEndsElsewhereAShortOneAndOneThatNeverLeftAreLeftAlone() {
        XCTAssertNil(LoopSplit.split(from0([(0, 2000), (0, 600)])))
        XCTAssertNil(LoopSplit.split(from0([(700, 0), (0, 0)])))
        XCTAssertNil(LoopSplit.split(from0((0..<20).map { (Double($0 % 2 == 0 ? 150 : 0), 0) })))
        XCTAssertNil(LoopSplit.split([]))
    }

    func testPointsWithNoPositionAreSkipped() throws {
        let pts = [C(lat: 0, lon: 0)] + from0([(2000, 0), (0, 0)])
        let turn = try XCTUnwrap(LoopSplit.split(pts)?.turn)
        XCTAssertEqual(pts[turn], at(2000, 0))
    }

    func testAWaitsWanderingFixesAreNotRoadDrivenBothWays() {
        let loop = from0([(0, 1000), (1000, 1000), (1000, 0), (0, 0)])
        // A long wait at the far corner, the fixes wandering a few metres to and fro.
        let wait = (0..<600).map { at(1000 + Double($0 % 2) * 4, 1000 + Double($0 % 3)) }
        XCTAssertEqual(LoopSplit.split(Array(loop[0..<21]) + wait + Array(loop[21...])), LoopSplit.Split(turn: nil))
    }

    func testMatchedHalvesStayJoinedAtTheTurn() throws {
        let p = path(from0([(0, 3000), (0, 0)]))
        var parts = try XCTUnwrap(RouteSnap.loopParts(p)).map(RouteSnap.raw)
        // The matcher moved the second half's start 40 m up the road from where the first one ends.
        let turn = try XCTUnwrap(parts[0].runs.last?.coords.last)
        let r = parts[1].runs[0]
        parts[1].runs[0] = RouteSnap.Run(coords: Array(r.coords.dropFirst()), speeds: Array(r.speeds.dropFirst()))
        let d = try XCTUnwrap(RouteSnap.loopDrawing(parts, of: p, halves: XCTUnwrap(RouteSnap.loopParts(p))))
        XCTAssertEqual(d.runs.filter { $0.way == "back" }.first?.coords.first, turn)
        XCTAssertEqual(d.runs.filter { $0.way == "back" }.first?.speeds.count, d.runs.filter { $0.way == "back" }.first?.coords.count)
    }

    func testATurnInAHoleIsNotJoinedAcrossIt() async throws {
        // North 3 km, then nothing until 1.4 km down the way back; and the same with five minutes and 180 m unrecorded, too short
        // to be far but not driven in sight either.
        let far = path(from0([(0, 3000)]) + (0...16).reversed().map { at(0, Double($0) * 100) })
        let back = [at(0, 2820)] + (0...27).reversed().map { at(0, Double($0) * 100) }
        let soon = path(from0([(0, 3000)]) + back), turn = try XCTUnwrap(soon.points.indices.max { soon.points[$0].lat < soon.points[$1].lat })
        let late = RouteSnap.Path(points: soon.points.enumerated().map { i, p in
            RouteSnap.Point(lat: p.lat, lon: p.lon, t: p.t! + (i > turn ? 300 : 0), s: p.s)
        }, start: soon.start, end: nil, sameSpot: true)
        for (p, most) in [(far, 500.0), (late, 150.0)] {
            let parts = try XCTUnwrap(RouteSnap.loopParts(p))
            XCTAssertEqual(parts.count, 2)
            var drawn: [RouteSnap.Drawing] = []
            for part in parts {
                let snapped = await RouteSnap.snap(part, source: FakeValhalla())
                drawn.append(try XCTUnwrap(snapped))
            }
            let d = try XCTUnwrap(RouteSnap.loopDrawing(drawn, of: p, halves: parts))
            XCTAssertEqual(d.gaps.count, 1)
            for line in d.runs.map(\.coords) + d.pieces.map(\.coords) {
                for (a, b) in zip(line, line.dropFirst()) { XCTAssertLessThan(abs(a.lat - b.lat) * 111_195, most, "a solid line over the hole") }
            }
        }
    }

    // MARK: The drive map

    /// A path as `RouteSnap.path` makes it: the parked pins (where the truck stood before and after) with the drive's points between.
    private func path(_ pts: [C]) -> RouteSnap.Path {
        let all = [pts[0]] + pts + [pts[pts.count - 1]]
        return RouteSnap.Path(points: all.enumerated().map { RouteSnap.Point(lat: $1.lat, lon: $1.lon, t: Double($0) * 10, s: 30) },
                              start: all[0], end: nil, sameSpot: true)
    }

    /// The drawn point of the lane nearest to a place, as metres east of it.
    private func east(of place: C, in line: [C]) throws -> Double {
        let near = try XCTUnwrap(line.min { abs($0.lat - place.lat) < abs($1.lat - place.lat) })
        return (near.lon - place.lon) * 111_195 * cos(32 * Double.pi / 180)
    }

    func testADriveThereAndBackIsTwoLanesWithNoStopWhereItTurned() throws {
        let p = path(from0([(0, 3000), (0, 0)]))
        let parts = try XCTUnwrap(RouteSnap.loopParts(p))
        XCTAssertEqual(parts.count, 2)
        XCTAssertEqual(parts[0].points.last, parts[1].points.first)
        XCTAssertEqual(parts[0].points.last?.lat ?? 0, at(0, 3000).lat, accuracy: 0.00001)
        let d = try XCTUnwrap(RouteSnap.loopDrawing(parts.map(RouteSnap.raw), of: p, halves: parts))
        XCTAssertTrue(d.laned)
        XCTAssertFalse(d.oneWay)
        XCTAssertEqual(d.legTags, [])
        XCTAssertEqual(d.start, p.start)
        XCTAssertNil(d.end)
        XCTAssertEqual(Set(d.runs.map(\.way)), ["out", "back"])
        let laid = RouteLanes.lay(d, zoom: 14)
        XCTAssertEqual(Set(laid.arrows.map(\.way)), ["out", "back"])
        // Northbound keeps east of the road, southbound west.
        let mid = at(0, 1500)
        XCTAssertGreaterThan(try east(of: mid, in: zip(d.runs, laid.runs).filter { $0.0.way == "out" }.flatMap(\.1)), 5)
        XCTAssertLessThan(try east(of: mid, in: zip(d.runs, laid.runs).filter { $0.0.way == "back" }.flatMap(\.1)), -5)
    }

    func testALoopWithNoSharedRoadIsOneLineOnItsRoadWithArrows() throws {
        let p = path(from0([(0, 3000), (1000, 3000), (1000, 0), (0, 0)]))
        let parts = try XCTUnwrap(RouteSnap.loopParts(p))
        XCTAssertEqual(parts.count, 1)
        let d = try XCTUnwrap(RouteSnap.loopDrawing(parts.map(RouteSnap.raw), of: p, halves: parts))
        XCTAssertTrue(d.oneWay)
        let laid = RouteLanes.lay(d, zoom: 14)
        XCTAssertFalse(laid.arrows.isEmpty)
        XCTAssertEqual(try east(of: at(0, 1500), in: laid.runs.flatMap { $0 }.filter { abs($0.lon - at(0, 0).lon) < 0.003 }), 0, accuracy: 0.5)
    }

    func testAnOrdinaryDriveIsNotInParts() {
        XCTAssertNil(RouteSnap.loopParts(path(from0([(0, 3000)]))))
    }
}
