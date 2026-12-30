import XCTest
@testable import Rivolt

/// The driving card's answer (the arrival first), its way line, and the labels of its graph: what it says with no destination, in reverse and
/// with a long place name, and that no label touches a line or another label, whatever the drive's shape.
@MainActor
final class NowDriveAnswerTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func destination(_ name: String, miles: String = "22.3") throws -> LiveDestination {
        let eta = ISO8601DateFormatter().string(from: t0.addingTimeInterval(47 * 60))
        return try JSON.decoder().decode(LiveDestination.self, from: Data(#"{"name":"\#(name)","lat":40.3,"lon":-100.4,"eta":"\#(eta)","miles_left":\#(miles)}"#.utf8))
    }

    // MARK: The answer

    func testTheArrivalLeadsWithTheDistanceAndThePlace() throws {
        let d = try destination("Test Depot")
        let a = NowDriveAnswer.make(destination: d, noTrip: false, range: "200 mi", metric: false)
        XCTAssertEqual(a.label, "Arrive")
        let when = NowChargeAnswer.clockParts(d.eta)
        XCTAssertEqual(a.big, when.time)
        XCTAssertEqual(a.unit, when.mark)
        XCTAssertEqual(a.sub, "22 mi to Test Depot")
        XCTAssertTrue(a.rangeUnderRing, "the range stays on the card, under the ring")
        XCTAssertEqual(NowDriveAnswer.make(destination: d, noTrip: false, range: "322 km", metric: true).sub, "36 km to Test Depot")
    }

    func testNoDestinationTheRangeLeadsAndSaysWhy() {
        let a = NowDriveAnswer.make(destination: nil, noTrip: true, range: "200 mi", metric: false)
        XCTAssertEqual(a.label, "Range left")
        XCTAssertEqual(a.big, "200 mi")
        XCTAssertNil(a.unit)
        XCTAssertEqual(a.sub, "No destination set in the truck")
        XCTAssertTrue(a.subQuiet)
        XCTAssertFalse(a.rangeUnderRing, "the range is not said twice")
        XCTAssertEqual(NowDriveAnswer.make(destination: nil, noTrip: true, range: nil, metric: false).big, "–", "a dash, never a made-up figure")
        // Not read yet, a failed read, or an account without the feature: the reason is not known, so none is given.
        let unknown = NowDriveAnswer.make(destination: nil, noTrip: false, range: "200 mi", metric: false)
        XCTAssertEqual(unknown.big, "200 mi")
        XCTAssertNil(unknown.sub)
    }

    func testALongOrMissingPlaceNameAndAMissingDistance() throws {
        let long = "Test Depot Public Library, North Branch and Community Center"
        XCTAssertEqual(NowDriveAnswer.make(destination: try destination(long), noTrip: false, range: nil, metric: false).sub, "22 mi to \(long)", "whole here; the card cuts it with dots on one line")
        XCTAssertEqual(NowDriveAnswer.make(destination: try destination("  "), noTrip: false, range: nil, metric: false).sub, "22 mi to go")
        XCTAssertEqual(NowDriveAnswer.make(destination: try destination("Work", miles: "null"), noTrip: false, range: nil, metric: false).sub, "To Work")
        XCTAssertNil(NowDriveAnswer.make(destination: try destination("", miles: "null"), noTrip: false, range: nil, metric: false).sub)
    }

    func testTheWayLineIsTheClocksShareOfTheTrip() {
        let eta = t0.addingTimeInterval(3600)
        XCTAssertEqual(try XCTUnwrap(NowDriveAnswer.progress(start: t0, eta: eta, clock: t0.addingTimeInterval(1800))), 0.5, accuracy: 1e-9)
        XCTAssertEqual(try XCTUnwrap(NowDriveAnswer.progress(start: t0, eta: eta, clock: t0.addingTimeInterval(60))), 1.0 / 60, accuracy: 1e-9, "the clock's share, also in the first minutes")
        XCTAssertNil(NowDriveAnswer.progress(start: t0, eta: eta, clock: eta.addingTimeInterval(1)), "an arrival time already past draws no line")
        XCTAssertNil(NowDriveAnswer.progress(start: t0, eta: nil, clock: t0), "no destination, no line")
        XCTAssertNil(NowDriveAnswer.progress(start: nil, eta: eta, clock: t0))
        XCTAssertNil(NowDriveAnswer.progress(start: t0, eta: t0.addingTimeInterval(30), clock: t0))
        XCTAssertEqual(NowDriveAnswer.toGo(eta: eta, clock: t0.addingTimeInterval(35 * 60 + 20)), "25 min to go")
        XCTAssertEqual(NowDriveAnswer.toGo(eta: eta.addingTimeInterval(3600), clock: t0.addingTimeInterval(1800)), "1 h 30 min to go")
        XCTAssertNil(NowDriveAnswer.toGo(eta: eta, clock: eta))
    }

    func testTheGearIsNamedWheneverItIsNotDrive() {
        XCTAssertEqual(NowDriveAnswer.legendNote(gear: "D", mode: "everyday"), NowSlotModel.driveModeWords("everyday"))
        XCTAssertEqual(NowDriveAnswer.legendNote(gear: "R", mode: "everyday"), "Reverse · \(NowSlotModel.driveModeWords("everyday"))")
        XCTAssertEqual(NowDriveAnswer.legendNote(gear: "n", mode: nil), "Neutral")
        XCTAssertEqual(NowDriveAnswer.legendNote(gear: "P", mode: ""), "Park")
        XCTAssertNil(NowDriveAnswer.legendNote(gear: "D", mode: nil))
        XCTAssertNil(NowDriveAnswer.legendNote(gear: nil, mode: nil))
    }

    // MARK: The graph's labels

    /// A drive of 22 minutes, a reading every 10 s, its speed and battery by the minute.
    private func model(mph: (Double) -> Double, pct: (Double) -> Double) throws -> NowDriveGraphModel {
        let rows = stride(from: 0.0, through: 22 * 60, by: 10).map { s in
            DriveSample(at: t0.addingTimeInterval(s), lat: 40, lon: -100, speedMph: max(0, mph(s / 60)), shiftState: "D", locationFixAt: nil, batteryLevelPct: pct(s / 60))
        }
        return try XCTUnwrap(NowDriveGraphModel.make(samples: rows, startedAt: t0, nowPct: pct(22), metric: false, time: { _ in "9:19 AM" }))
    }

    func testNoLabelTouchesALineOrAnotherLabelWhateverTheDrive() throws {
        let speeds: [(String, (Double) -> Double)] = [
            ("fast start, peak at the far left", { $0 < 0.7 ? $0 * 100 : max(30, 70 - ($0 - 0.7) * 2) }),
            ("peak in the first minutes", { $0 < 3 ? $0 * 21 : 55 + 8 * sin($0 / 3) - $0 }),
            ("city", { 25 + 20 * sin($0 * 1.3) }),
            ("steady highway", { $0 < 2 ? $0 * 35 : 70 }),
            ("peak at the end", { 20 + $0 * 2.5 }),
            ("stop in the middle", { abs($0 - 11) < 2 ? 0 : 45 }),
            ("slow all the way", { _ in 12 }),
        ]
        let batteries: [(String, (Double) -> Double)] = [
            ("four percent", { 71 - $0 * 4 / 22 }), ("one percent", { 71 - $0 / 22 }), ("steep", { 90 - $0 * 1.2 }), ("going up downhill", { 40 + $0 * 0.1 }),
        ]
        var checked = 0
        for w in [CGFloat(288), 311, 329, 361, 398] {
            for (sName, mph) in speeds {
                for (bName, pct) in batteries {
                    let m = try model(mph: mph, pct: pct)
                    let l = NowDriveGraph.layout(m, nowPct: Int(pct(22).rounded()), w: w, h: NowDriveGraph.plotHeight)
                    let what = "\(sName), battery \(bName), width \(w)"
                    XCTAssertNotNil(l.start, what)
                    XCTAssertNotNil(l.end, what)
                    let boxes = l.boxes
                    for (i, a) in boxes.enumerated() {
                        XCTAssertTrue(a.minX >= 0 && a.maxX <= w && a.minY >= 0 && a.maxY <= NowDriveGraph.plotHeight - NowDriveGraph.padB, "inside the plot: \(what) \(a)")
                        XCTAssertFalse(NowGraphLabelPlacement.hits(a, lines: [l.speed, l.soc]), "label on a line: \(what) \(a)")
                        XCTAssertFalse(a.intersects(CGRect(x: l.now.x - 5, y: l.now.y - 5, width: 10, height: 10)), "label on the dot: \(what) \(a)")
                        for b in boxes[(i + 1)...] { XCTAssertFalse(a.insetBy(dx: -2, dy: -1).intersects(b), "labels touch: \(what) \(a) \(b)") }
                    }
                    checked += 1
                }
            }
        }
        XCTAssertEqual(checked, 5 * 7 * 4)
    }

    func testTheBatteryLineIsNamedAtBothEndsWithTheRingsValue() throws {
        let m = try model(mph: { _ in 50 }, pct: { 71 - $0 * 4 / 22 })
        XCTAssertEqual(m.startPct, 71)
        let l = NowDriveGraph.layout(m, nowPct: 67, w: 329, h: NowDriveGraph.plotHeight)
        XCTAssertEqual(l.start?.text, "71%")
        XCTAssertEqual(l.end?.text, "67%")
        XCTAssertLessThan(try XCTUnwrap(l.start).at.x, try XCTUnwrap(l.end).at.x)
        // The battery line stays clear of the floor: a few percent used is not a line falling to empty.
        XCTAssertLessThan(l.soc.map(\.y).max() ?? 0, NowDriveGraph.plotHeight - NowDriveGraph.padB - 20)
        // With no battery reading the ends are not named and nothing is invented.
        XCTAssertNil(NowDriveGraph.layout(m, nowPct: nil, w: 329, h: NowDriveGraph.plotHeight).end)
    }
}
