import CoreGraphics
import XCTest
@testable import Rivolt

private typealias C = RouteSnap.Coord
private typealias P = RouteSnap.Point

/// Metres north and east of a made-up corner: the web's points (wayFill.test.ts), so both hold the same rule.
private func at(_ north: Double, _ east: Double) -> C { C(lat: north / 111_195, lon: east / 111_195) }

private func line(_ pts: [(Double, Double)]) -> RouteSnap.Run {
    RouteSnap.Run(coords: pts.map { at($0.0, $0.1) }, speeds: pts.map { _ in 30 })
}

private func drawing(_ runs: [RouteSnap.Run], gaps: [RouteSnap.Gap] = []) -> RouteSnap.Drawing {
    RouteSnap.Drawing(pieces: [], routedGaps: [], gaps: gaps, start: nil, end: nil, hasSpeed: true, runs: runs)
}

/// The way there, with a hole the router left between 500 m and 1500 m east.
private let out = drawing([line([(0, 0), (0, 500)]), line([(0, 1500), (0, 2000)])], gaps: [RouteSnap.Gap(from: at(0, 500), to: at(0, 1500))])
private let backRoad: [(Double, Double)] = [(8, 2000), (8, 1500), (8, 1200), (88, 1000), (8, 800), (8, 500), (8, 0)]

final class WayFillTests: XCTestCase {
    private func filled(_ back: RouteSnap.Drawing, _ recorded: [P] = []) -> RouteSnap.Drawing {
        RouteSnap.fillFromOtherWay([out, back], recorded: [recorded, []])[0]
    }

    private func rec(_ north: Double, _ east: Double, _ t: Double) -> P { P(lat: at(north, east).lat, lon: at(north, east).lon, t: t, s: 30) }

    /// Fixes `step` metres apart going east from `east`, `every` seconds apart from `t`. A helper, so that no test line adds mapped ranges
    /// together: the older Xcode on GitHub gives up type-checking those.
    private func recs(_ range: ClosedRange<Int>, north: Double = 0, from east: Double = 0, by step: Double = 100, t: Double = 0, every: Double = 10) -> [P] {
        var out: [P] = []
        for i in range {
            let n = Double(i)
            out.append(rec(north, east + n * step, t + n * every))
        }
        return out
    }

    func testAHoleTakesTheRoadTheOtherWayTook() {
        let got = filled(drawing([line(backRoad)]))
        let all = got.runs.flatMap(\.coords)
        XCTAssertEqual(all.map { ($0.lon * 111_195).rounded() }, [0, 500, 500, 800, 1000, 1200, 1500, 1500, 2000])
        XCTAssertEqual(all.map { ($0.lat * 111_195).rounded() }, [0, 0, 8, 8, 88, 8, 8, 0, 0])
        XCTAssertEqual(got.runs.map(\.filled), [false, true, false])
        XCTAssertEqual(got.routedGaps.count, 1)
        XCTAssertTrue(got.gaps.isEmpty)
    }

    func testARoadTooLongForTheTimeRecordedIsNotTaken() {
        let back = drawing([line(backRoad)])
        XCTAssertTrue(filled(back, [rec(0, 500, 0), rec(0, 1500, 60)]).gaps.isEmpty)
        XCTAssertEqual(filled(back, [rec(0, 500, 0), rec(0, 1500, 10)]), out)
        // One stray fix does not hide how long it took.
        XCTAssertEqual(filled(back, [rec(0, 500, 0), rec(5000, 1000, 5), rec(0, 1500, 10)]), out)
    }

    /// A hole that starts at the very first fix, with the start pin lying on it: the fix keeps its time.
    func testAPinOnTheHolesFirstFixDoesNotHideTheTime() {
        var pin = rec(0, 500, -60)
        pin.pin = true
        XCTAssertEqual(filled(drawing([line(backRoad)]), [pin, rec(0, 500, 0), rec(0, 1500, 10)]), out)
    }

    func testARoadThatDoesNotExplainTheHoleIsNotTaken() {
        let cases: [String: RouteSnap.Drawing] = [
            "200 m away": drawing([line(backRoad.map { ($0.0 + 200, $0.1) })]),
            "a long way round": drawing([line([(8, 2000), (8, 1800), (68, 1800), (68, 200), (8, 200), (8, 0)])]),
            "the same direction": drawing([line(backRoad.reversed())]),
            "a hole of its own": drawing([line([(8, 2000), (8, 1500)]), line([(8, 1200), (8, 800), (8, 500), (8, 0)])],
                                         gaps: [RouteSnap.Gap(from: at(8, 1500), to: at(8, 1200))]),
            "a detour": drawing([line([(8, 2000), (8, 1500), (2000, 1000), (8, 500), (8, 0)])]),
        ]
        for (name, back) in cases { XCTAssertEqual(filled(back), out, name) }
        var guessed = line([(8, 1500), (8, 1200), (88, 1000), (8, 800)])
        guessed.filled = true
        XCTAssertEqual(filled(drawing([line([(8, 2000), (8, 1500)]), guessed, line([(8, 800), (8, 500), (8, 0)])])), out, "filled in itself")
    }

    // MARK: Turns narrower than the lanes (ways.test.ts)

    private func dense(_ p: [(CGFloat, CGFloat)]) -> [CGPoint] {
        var out: [CGPoint] = []
        for (a, b) in zip(p, p.dropFirst()) {
            for i in 0..<20 {
                let t = CGFloat(i) / 20
                out.append(CGPoint(x: a.0 + (b.0 - a.0) * t, y: a.1 + (b.1 - a.1) * t))
            }
        }
        out.append(CGPoint(x: p[p.count - 1].0, y: p[p.count - 1].1))
        return out
    }

    private func lane(_ pts: [(CGFloat, CGFloat)], offset: CGFloat? = nil) -> [CGPoint] {
        let m = WayLanes.map
        let look = WayLanes.Look(line: m.line, casing: m.casing, offset: offset ?? m.offset, arrowLong: m.arrowLong, arrowWide: m.arrowWide, rim: m.rim, round: m.round)
        return WayLanes.lanes([(way: "back", points: dense(pts))], look: look, taper: 28, join: 0)[0]
    }

    private func sticks(_ p: [CGPoint]) -> Int {
        let s = WayLanes.lengths(p), total = s[s.count - 1]
        func at(_ d: CGFloat) -> CGPoint {
            let k = max(1, s.firstIndex { $0 >= d } ?? p.count - 1)
            let t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0
            return CGPoint(x: p[k - 1].x + (p[k].x - p[k - 1].x) * t, y: p[k - 1].y + (p[k].y - p[k - 1].y) * t)
        }
        return stride(from: 40, through: total - 40, by: 1).filter { hypot(at($0 - 8).x - at($0 + 8).x, at($0 - 8).y - at($0 + 8).y) < 4 }.count
    }

    func testATurnNarrowerThanTheLanesLeavesNoStick() {
        for (across, reach) in [(CGFloat(7), CGFloat(170)), (16, 195)] {
            let got = lane([(0, 100), (200, 100), (200, 100 + across), (0, 130 + across)])
            XCTAssertEqual(sticks(got), 0, "across \(across)")
            XCTAssertGreaterThan(got.map(\.x).max()!, reach, "across \(across)")
        }
    }

    func testASideStreetDrivenInAndOutStays() {
        for x in [CGFloat(200), 385] {
            for offset in [0, WayLanes.map.offset] {
                let got = lane([(0, 100), (x, 100), (x, 125), (x + 1, 125), (x + 1, 100), (400, 100)], offset: offset)
                XCTAssertGreaterThan(got.map(\.y).max()!, 118, "\(x) \(offset)")
            }
        }
    }

    // MARK: Arrows (wayRoute.test.ts)

    func testNoArrowPointsAlongAStretchNotKnownToBeDriven() {
        let road = (0...20).map { C(lat: 0, lon: Double($0) * 0.0003) }
        func r(_ way: String, _ c: [C]) -> RouteSnap.Run { RouteSnap.Run(coords: c, speeds: c.map { _ in 30 }, way: way) }
        let runs = [r("out", road), r("back", Array(road[15...].reversed())), r("back", Array(road[...5].reversed()))]
        var d = RouteSnap.Drawing(pieces: [], routedGaps: [], gaps: [RouteSnap.Gap(from: road[15], to: road[5])], start: road[0], end: road[0], hasSpeed: true, runs: runs)
        d.laned = true
        let zoom = 15.0, laid = RouteLanes.lay(d, zoom: zoom)
        XCTAssertFalse(laid.arrows.isEmpty)
        let perPoint = 40_075_017 / (512 * pow(2, zoom))
        for a in laid.arrows {
            let x = a.at.lon * 111_195 / perPoint, lo = road[5].lon * 111_195 / perPoint, hi = road[15].lon * 111_195 / perPoint
            let off = hypot(max(lo - x, 0, x - hi), a.at.lat * 111_195 / perPoint)
            XCTAssertGreaterThanOrEqual(off, Double(WayLanes.map.arrowLong) - 0.1, "\(a.way) \(a.at)")
        }
    }

    // MARK: A hole left open

    /// As on the web, the hole is part of its way's line: moved into that lane, from where one line stops to where the next starts.
    func testAnOpenHoleIsDrawnInItsLane() {
        let road = (0...20).map { C(lat: 0, lon: Double($0) * 0.0003) }
        func r(_ way: String, _ c: [C]) -> RouteSnap.Run { RouteSnap.Run(coords: c, speeds: c.map { _ in 30 }, way: way) }
        let runs = [r("out", Array(road[...5])), r("out", Array(road[15...])), r("back", road.reversed())]
        var d = RouteSnap.Drawing(pieces: [], routedGaps: [], gaps: [RouteSnap.Gap(from: road[5], to: road[15])], start: road[0], end: road[0], hasSpeed: true, runs: runs)
        d.laned = true
        let laid = RouteLanes.lay(d, zoom: 15)
        func metres(_ a: C, _ b: C) -> Double { RouteSnap.haversine(P(lat: a.lat, lon: a.lon), P(lat: b.lat, lon: b.lon)) }
        XCTAssertEqual(laid.gaps.count, 1)
        XCTAssertLessThan(metres(laid.gaps[0].first!, laid.runs[0].last!), 1)
        XCTAssertLessThan(metres(laid.gaps[0].last!, laid.runs[1].first!), 1)
        XCTAssertGreaterThan(metres(laid.gaps[0].first!, road[5]), 7, "beside the road, in its lane")
    }

    func testAStretchTheRouterFilledIsDrawnLikeTheRest() throws {
        let filled = try XCTUnwrap(RouteSnap.filledRun([at(0, 0), at(0, 500)], from: 20, to: 40))
        XCTAssertEqual(RouteSnap.GradientStyle.of(filled), RouteSnap.GradientStyle.of(line([(0, 0), (0, 500)])))
    }

    // MARK: The router's own fill (snap.ts)

    private func path(_ pts: [P]) -> RouteSnap.Path {
        RouteSnap.Path(points: pts, start: C(lat: pts[0].lat, lon: pts[0].lon), end: C(lat: pts.last!.lat, lon: pts.last!.lon), sameSpot: false)
    }

    /// 500 m recorded, 1 km with nothing over `seconds`, 500 m recorded.
    private func holed(_ seconds: Double) -> RouteSnap.Path {
        let near: [P] = recs(0...5)
        let far: [P] = recs(0...5, from: 1500, t: 50 + seconds)
        return path(near + far)
    }

    func testARoadTheRouterFindsMustExplainTheHole() async {
        let fair = await RouteSnap.snap(holed(120), source: HoleRouter(north: 100))
        XCTAssertEqual(fair?.gaps.count, 0)
        let long = await RouteSnap.snap(holed(600), source: HoleRouter(north: 3000))
        XCTAssertEqual(long?.gaps.count, 1, "much longer than the line across")
        XCTAssertEqual(long?.routedGaps.count, 0)
        let fast = await RouteSnap.snap(holed(10), source: HoleRouter(north: 100))
        XCTAssertEqual(fast?.gaps.count, 1, "too long for the time recorded")
    }

    // MARK: Limited GPS data (the web's note over its route map, same condition)

    func testTheLimitedGPSNoteShowsForAFilledStretchOrPoorFixesAndNotOtherwise() async throws {
        let start = JSON.parseDate("2026-01-01T10:00:00Z")!, end = start.addingTimeInterval(300)
        // 60 samples 5 s and about 90 m apart; `age` seconds is how old the fix was (nil: none sent).
        func samples(_ age: (Int) -> Double?, lat: (Int) -> Double = { Double($0) * 0.0008 }) -> [DriveSample] {
            (0..<60).map { i in
                let t = start.addingTimeInterval(Double(i) * 5)
                return DriveSample(at: t, lat: 1 + lat(i), lon: 1, speedMph: 40, shiftState: "D", locationFixAt: age(i).map { t.addingTimeInterval(-$0) })
            }
        }
        let defaults = MapsConfig.GPSThresholds()
        func shows(_ s: [DriveSample], _ share: Double = 0, _ limits: MapsConfig.GPSThresholds = MapsConfig.GPSThresholds()) -> Bool {
            LimitedGPS.shows(samples: s, from: start, to: end, filledShare: share, thresholds: limits)
        }
        let good = samples { _ in 1 }
        XCTAssertFalse(shows(good))
        XCTAssertFalse(shows(good, 0.04))
        XCTAssertTrue(shows(good, 0.05), "a twentieth of the route filled in")
        XCTAssertFalse(shows(samples { $0 < 24 ? nil : 1 }), "24 of 60 without a fix time is not over 0.4")
        XCTAssertTrue(shows(samples { $0 < 25 ? nil : 1 }))
        XCTAssertFalse(shows(samples { $0 < 18 ? 400 : 1 }), "18 of 60 old is not over 0.3")
        XCTAssertTrue(shows(samples { $0 < 19 ? 400 : 1 }))
        // Two steps of over half a mile in 5 s; one is a stray.
        XCTAssertFalse(shows(samples({ _ in 1 }, lat: { $0 < 30 ? Double($0) * 0.0008 : 0.02 + Double($0) * 0.0008 })))
        XCTAssertTrue(shows(samples({ _ in 1 }, lat: { $0 == 30 ? 0.05 : Double($0) * 0.0008 })))
        XCTAssertFalse(shows([], 0))
        // The server's thresholds are used when it sends them.
        let cfg = try JSON.decoder().decode(MapsConfig.self, from: Data(#"{"gps":{"missing_pct":0.9,"stale_sec":600,"jump_count":5}}"#.utf8))
        XCTAssertFalse(shows(samples { _ in 400 }, 0, try XCTUnwrap(cfg.gps)))
        XCTAssertTrue(shows(samples { _ in 400 }, 0, defaults))
        // The share is the recorded trace's holes, weighed by each half's length.
        let fair = await RouteSnap.snap(holed(120), source: HoleRouter(north: 100))
        XCTAssertEqual(try XCTUnwrap(fair).filledShare, 0.5, accuracy: 0.01)
        var whole = drawing([line([(0, 0), (0, 2000)])])
        whole.pieces = [RouteSnap.Piece(coords: [at(0, 0), at(0, 2000)], speed: nil)]
        var half = whole
        half.filledShare = 0.2
        XCTAssertEqual(try XCTUnwrap(RouteSnap.merge([whole, half])).filledShare, 0.1, accuracy: 0.001)
    }

    // MARK: What the reviewer of #3350 found

    /// 500 m recorded, 1 km with nothing, 500 m recorded; `home` runs it the other way, a lane over.
    private var holedThere: RouteSnap.Path {
        let near: [P] = recs(0...5)
        let far: [P] = recs(0...5, from: 1500, t: 170)
        return path(near + far)
    }
    private var holedHome: RouteSnap.Path {
        let far: [P] = recs(0...5, north: 8, from: 2000, by: -100, t: 1000)
        let near: [P] = recs(0...5, north: 8, from: 500, by: -100, t: 1170)
        return path(far + near)
    }

    func testAWayTheMatcherFailedOnKeepsItsHoleOpen() async throws {
        let there = await RouteSnap.snap(holedThere, source: HoleRouter(north: 3000))
        let failed = await RouteSnap.snap(holedHome, source: NoMatcher())
        let home = try XCTUnwrap(failed, "the recorded line, with its hole declared")
        XCTAssertEqual(home.gaps.count, 1)
        XCTAssertEqual(home.filledShare, 0.5, accuracy: 0.01)
        let both = RouteSnap.fillFromOtherWay([try XCTUnwrap(there), home], recorded: [holedThere.points, holedHome.points])
        XCTAssertEqual(both.flatMap(\.gaps).count, 2, "neither way recorded that stretch")
    }

    func testAWayRecordedOnlyInFarApartFixesLendsNoRoad() async throws {
        let there = await RouteSnap.snap(holedThere, source: HoleRouter(north: 3000))
        let sparse = path((0...3).map { rec(8, 2000 - Double($0) * 600, 1000 + Double($0) * 60) })
        let snapped = await RouteSnap.snap(sparse, source: HoleRouter(north: 3000))
        let home = try XCTUnwrap(snapped, "nothing but holes, and they are declared")
        XCTAssertEqual(home.gaps.count, 3)
        XCTAssertEqual(home.filledShare, 1, accuracy: 0.01)
        let both = RouteSnap.fillFromOtherWay([try XCTUnwrap(there), home], recorded: [holedThere.points, sparse.points])
        XCTAssertEqual(both[0].gaps.count, 1, "its straight steps are not a road")
        // And it takes the road of a way that did record it.
        let out = path((0...20).map { rec(0, Double($0) * 100, Double($0) * 10) })
        let whole = await RouteSnap.snap(out, source: HoleRouter(north: 3000))
        let taken = RouteSnap.fillFromOtherWay([home, try XCTUnwrap(whole)], recorded: [sparse.points, out.points])
        XCTAssertEqual(taken[0].gaps.count, 0)
    }

    func testTheMapFramesTheEndsOfOpenHoles() async throws {
        // 500 m recorded near home, then fixes 2 km apart out to 6.5 km.
        let near: [P] = recs(0...5)
        let apart: [P] = recs(1...3, from: 500, by: 2000, t: 50, every: 200)
        let way = path(near + apart)
        let snapped = await RouteSnap.snap(way, source: HoleRouter(north: 3000 * 3))
        let east = try XCTUnwrap(snapped).allCoords.map { $0.lon * 111_195 }
        XCTAssertEqual(try XCTUnwrap(east.max()) - XCTUnwrap(east.min()), 6500, accuracy: 1)
    }

    private func wholeBack() -> RouteSnap.Path { path((0...20).map { rec(8, 2000 - Double($0) * 100, 1000 + Double($0) * 10) }) }

    private func open(_ way: RouteSnap.Path) async throws -> (before: Int, after: Int) {
        let a = await RouteSnap.snap(way, source: HoleRouter(north: 3000)), b = await RouteSnap.snap(wholeBack(), source: HoleRouter(north: 3000))
        let got = RouteSnap.fillFromOtherWay([try XCTUnwrap(a), try XCTUnwrap(b)], recorded: [way.points, wholeBack().points])
        return (try XCTUnwrap(a).gaps.count, got[0].gaps.count)
    }

    func testAHoleWithOneLoneFixInItFillsFromTheOtherWay() async throws {
        let near: [P] = recs(0...5)
        let lone: [P] = [rec(0, 1100, 110)]
        let far: [P] = recs(0...5, from: 1700, t: 170)
        let got = try await open(path(near + lone + far))
        XCTAssertEqual(got.before, 2)
        XCTAssertEqual(got.after, 0)
    }

    func testAHoleBetweenAPinAndTheRecordingFillsFromTheOtherWay() async throws {
        var start = rec(0, 0, -60), end = rec(0, 2000, 160)
        start.pin = true
        end.pin = true
        let first = try await open(path([start] + (0...10).map { rec(0, 1000 + Double($0) * 100, Double($0) * 10) }))
        XCTAssertEqual(first.before, 1)
        XCTAssertEqual(first.after, 0)
        let last = try await open(path((0...10).map { rec(0, Double($0) * 100, Double($0) * 10) } + [end]))
        XCTAssertEqual(last.before, 1)
        XCTAssertEqual(last.after, 0)
    }

    func testARoundTripsGPSNoteReadsEveryLeg() throws {
        func route(_ from: String, _ to: String) throws -> DriveRoute {
            try JSON.decoder().decode(DriveRoute.self, from: Data(#"{"ID":"d","StartedAt":"\#(from)","EndedAt":"\#(to)","StartLat":1,"StartLon":1,"EndLat":1,"EndLon":1}"#.utf8))
        }
        func leg(_ from: String, _ to: String) throws -> DriveDetailModel.Leg {
            let l = ActivityLeg(id: from, startedAt: JSON.parseDate(from)!, endedAt: JSON.parseDate(to)!, distanceMi: 1, parkedMinAfter: nil)
            return DriveDetailModel.Leg(leg: l, route: try route(from, to), samples: nil)
        }
        let legs = [try leg("2026-01-01T10:00:00Z", "2026-01-01T10:10:00Z"), try leg("2026-01-01T11:00:00Z", "2026-01-01T11:10:00Z")]
        let span = try XCTUnwrap(LimitedGPS.span(drive: legs[0].route, legs: legs))
        XCTAssertEqual(span.from, JSON.parseDate("2026-01-01T10:00:00Z"))
        XCTAssertEqual(span.to, JSON.parseDate("2026-01-01T11:10:00Z"))
        XCTAssertEqual(LimitedGPS.span(drive: legs[1].route, legs: [])?.from, JSON.parseDate("2026-01-01T11:00:00Z"))
    }

    func testALimitTheServerDoesNotSendKeepsTheWebsDefault() throws {
        let cfg = try JSON.decoder().decode(MapsConfig.self, from: Data(#"{"features":{"design_preview":["gap_dim"]},"gps":{"missing_pct":0.9}}"#.utf8))
        XCTAssertEqual(cfg.gps?.missingPct, 0.9)
        XCTAssertEqual(cfg.gps?.staleSec, 300)
        XCTAssertEqual(cfg.gps?.jumpCount, 2)
        XCTAssertEqual(cfg.features?.designPreview, ["gap_dim"])
    }

    // MARK: The start pin

    func testAPinOnTheFirstRecordedPlaceDoesNotTakeItsTime() throws {
        let drive = try JSON.decoder().decode(DriveRoute.self, from: Data(#"{"ID":"d","StartedAt":"2026-01-01T10:00:00Z","EndedAt":"2026-01-01T10:05:00Z","StartLat":0.001,"StartLon":0.001,"EndLat":0.003,"EndLon":0.003}"#.utf8))
        func sample(_ at: String, _ v: Double) -> DriveSample {
            DriveSample(at: JSON.parseDate(at)!, lat: v, lon: v, speedMph: 20, shiftState: "D", locationFixAt: nil)
        }
        let p = try XCTUnwrap(RouteSnap.path(drive: drive, samples: [sample("2026-01-01T10:00:00Z", 0.001), sample("2026-01-01T10:02:00Z", 0.002), sample("2026-01-01T10:04:00Z", 0.003)]))
        XCTAssertEqual(RouteSnap.clean(p.points).first?.t, JSON.parseDate("2026-01-01T10:00:00Z")!.timeIntervalSince1970)
    }
}

/// Matches every segment to itself and routes a hole through a place `north` metres off its middle.
private struct HoleRouter: RouteSnapSource {
    let north: Double

    func valhallaTrace(_ body: ValhallaTraceRequest) async throws -> ValhallaTraceResponse {
        let shape = body.shape.map { C(lat: $0.lat, lon: $0.lon) }
        return ValhallaTraceResponse(matchings: [.init(geometry: encode6(shape))], tracepoints: shape.map { _ in .init(matchingsIndex: 0, distance: 0) })
    }

    func valhallaRoute(_ body: ValhallaRouteRequest) async throws -> ValhallaRouteResponse {
        let a = body.locations[0], b = body.locations[1]
        let mid = C(lat: a.lat + north / 111_195, lon: (a.lon + b.lon) / 2)
        return ValhallaRouteResponse(trip: .init(legs: [.init(shape: encode6([C(lat: a.lat, lon: a.lon), mid, C(lat: b.lat, lon: b.lon)]))]))
    }
}

/// Both services down.
private struct NoMatcher: RouteSnapSource {
    struct Down: Error {}
    func valhallaTrace(_ body: ValhallaTraceRequest) async throws -> ValhallaTraceResponse { throw Down() }
    func valhallaRoute(_ body: ValhallaRouteRequest) async throws -> ValhallaRouteResponse { throw Down() }
}

private func encode6(_ pts: [C]) -> String {
    var out = "", last = [0, 0]
    for p in pts {
        for (i, v) in [p.lat, p.lon].enumerated() {
            let e = Int((v * 1e6).rounded())
            var d = e - last[i]
            last[i] = e
            d = d < 0 ? ~(d << 1) : d << 1
            while d >= 0x20 { out.unicodeScalars.append(UnicodeScalar(UInt8((0x20 | (d & 0x1f)) + 63))); d >>= 5 }
            out.unicodeScalars.append(UnicodeScalar(UInt8(d + 63)))
        }
    }
    return out
}
