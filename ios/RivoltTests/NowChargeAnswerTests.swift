import SwiftUI
import XCTest
@testable import Rivolt

/// The charging card's answer (the finish time first) and the labels of its graph: what it says when something is not known, and that no two
/// labels in the plot touch.
@MainActor
final class NowChargeAnswerTests: XCTestCase {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func answer(eta: ChargeETA.Result?, live: Bool = true, limit: Double? = 80) -> NowAnswer {
        NowChargeAnswer.make(eta: eta, live: live, limitPct: limit, range: "186 mi",
                             whenDone: NowChargeAnswer.whenDone(socPct: 44, rangeKm: 300, limitPct: limit, metric: false), clock: t0)
    }

    // MARK: The answer

    func testTheFinishTimeLeadsWithTheTimeLeftUnderIt() {
        let a = answer(eta: .init(minutes: 30, source: .estimate))
        XCTAssertEqual(a.label, "Reaches 80% at")
        let when = NowChargeAnswer.clockParts(t0.addingTimeInterval(1800))
        XCTAssertEqual(a.big, when.time)
        XCTAssertEqual(a.unit, when.mark)
        XCTAssertEqual(a.sub, "30 min left (est.)")
        XCTAssertEqual(a.third, "339 mi when done")
        XCTAssertTrue(a.rangeUnderRing)
        // The truck's own figure is shown plainly, and a charge to 100% is "Full".
        XCTAssertEqual(answer(eta: .init(minutes: 30, source: .truck)).sub, "30 min left")
        XCTAssertEqual(answer(eta: .init(minutes: 30, source: .truck), limit: 100).label, "Full at")
    }

    func testLimitUnknownStillSaysWhenItIsDoneAndInventsNoLevel() {
        let a = answer(eta: .init(minutes: 45, source: .truck), limit: nil)
        XCTAssertEqual(a.label, "Done at")
        XCTAssertEqual(a.sub, "45 min left")
        XCTAssertNil(a.third, "no range at a limit nobody knows")
        XCTAssertFalse([a.label, a.big, a.sub ?? ""].contains { $0.contains("%") })
    }

    func testFinishTimeUnknownTheRangeLeadsAndNoTimeIsShown() {
        let a = answer(eta: nil)
        XCTAssertEqual(a.label, "Range")
        XCTAssertEqual(a.big, "186 mi")
        XCTAssertNil(a.unit)
        XCTAssertEqual(a.sub, "Charging to 80%")
        XCTAssertTrue(a.subQuiet)
        XCTAssertFalse(a.rangeUnderRing, "the range is not said twice")
        // Nothing known at all: a dash, never a made-up figure.
        let bare = NowChargeAnswer.make(eta: nil, live: true, limitPct: nil, range: nil, whenDone: nil, clock: t0)
        XCTAssertEqual(bare.big, "–")
        XCTAssertNil(bare.sub)
        XCTAssertNil(bare.third)
    }

    func testAnOldReadingShowsNoFinishTime() {
        // Counted from now, the time would move on by itself while nothing new arrives.
        let a = answer(eta: .init(minutes: 30, source: .truck), live: false)
        XCTAssertEqual(a.label, "Range")
        XCTAssertEqual(a.big, "186 mi")
        XCTAssertEqual(answer(eta: .init(minutes: 0, source: .truck)).label, "Range", "no time left is not a finish time")
    }

    func testTheChipNamesTheChargerAndKeepsThePowerUntilItsLineIsDrawn() {
        let chip = "Charging · 101 kW · done by 10:11 AM"
        XCTAssertEqual(NowChargeAnswer.chip(chip, charger: "Rivian charger", powerOnGraph: true), "Charging · Rivian charger")
        XCTAssertEqual(NowChargeAnswer.chip(chip, charger: "Rivian charger", powerOnGraph: false), "Charging · 101 kW · Rivian charger")
        XCTAssertEqual(NowChargeAnswer.chip(chip, charger: nil, powerOnGraph: true), "Charging")
    }

    // MARK: The graph's labels

    private func model(from: Double, to: Double, target: Double?, minutes: Int, etaHours: Double?) throws -> NowChargeGraphModel {
        let pts = stride(from: 0, through: minutes * 60, by: 30).map { (at: t0.addingTimeInterval(Double($0)), f: Double($0) / Double(minutes * 60)) }
        // A fast charge's shape: quick at first, slower later; the power falls and the battery warms.
        let curve = ChargeCurve.Series(soc: pts.map { .init(at: $0.at, value: from + (to - from) * ($0.f * (2 - $0.f))) },
                                       power: pts.map { .init(at: $0.at, value: 220 - 120 * $0.f) },
                                       packAvgC: pts.map { .init(at: $0.at, value: 21 + 14 * $0.f) })
        return try XCTUnwrap(NowChargeGraphModel.make(series: curve, startPct: from, nowPct: to, target: target, etaHours: etaHours, powerKw: 100, packC: 35, now: t0.addingTimeInterval(Double(minutes * 60))))
    }

    func testNoTwoLabelsInThePlotTouchWhateverTheCharge() throws {
        var checked = 0
        for w in [CGFloat(288), 311, 329, 361, 398] {                  // card widths from the smallest phone to the largest
            for (from, to) in [(5.0, 9.0), (15, 44), (22, 75), (41, 59), (60, 79), (10, 96), (78, 79.6)] {
                for target in [80.0, 100, nil] as [Double?] {
                    for (minutes, eta) in [(4, 1.5), (25, 0.5), (90, 0.1), (390, 0.6), (30, nil)] as [(Int, Double?)] {
                        let m = try model(from: from, to: to, target: target, minutes: minutes, etaHours: eta)
                        let l = NowChargeGraph.layout(m, w: w, h: NowChargeGraph.plotHeight)
                        let boxes = l.boxes(w: w)
                        let what = "w \(w) \(from)→\(to) target \(String(describing: target)) \(minutes) min eta \(String(describing: eta))"
                        for (i, a) in boxes.enumerated() {
                            XCTAssertGreaterThanOrEqual(a.minX, 0, "inside the plot: \(what)")
                            XCTAssertLessThanOrEqual(a.maxX, w + 0.5, "inside the plot: \(what)")
                            XCTAssertGreaterThanOrEqual(a.minY, 0, "inside the plot: \(what)")
                            for b in boxes[(i + 1)...] { XCTAssertFalse(a.insetBy(dx: -2, dy: -1).intersects(b), "labels touch: \(what) \(a) \(b)") }
                        }
                        // The value now never sits on its own dot or on the limit's.
                        let nowBox = boxes[l.start == nil ? 0 : 1]
                        for dot in [l.now] + (l.end.map { [$0] } ?? []) {
                            XCTAssertFalse(nowBox.intersects(CGRect(x: dot.x - 4, y: dot.y - 4, width: 8, height: 8)), "value on a dot: \(what)")
                        }
                        checked += 1
                    }
                }
            }
        }
        XCTAssertEqual(checked, 5 * 7 * 3 * 5)
    }

    func testThePillNamesTheLevelOnlyAndTheLinesNameTheirStart() throws {
        let m = try model(from: 15, to: 44, target: 80, minutes: 25, etaHours: 0.5)
        let l = NowChargeGraph.layout(m, w: 329, h: NowChargeGraph.plotHeight)
        XCTAssertEqual(l.pill, "80%", "the card's answer says the time")
        XCTAssertEqual(l.startText, "15%")
        XCTAssertEqual(l.nowText, "44%")
        XCTAssertEqual(m.powerStart, "220 kW")
        XCTAssertEqual(m.powerNow, "100")
        XCTAssertNotNil(m.packStart)
        XCTAssertTrue(m.showsPower && m.showsPack)
        // No limit above the battery: no pill and no dotted way on.
        XCTAssertNil(NowChargeGraph.layout(try model(from: 15, to: 44, target: nil, minutes: 25, etaHours: nil), w: 329, h: NowChargeGraph.plotHeight).pill)
    }

    // MARK: The first minutes

    func testTheGraphsPlaceIsHeldFromTheStartSoNothingMovesWhenItArrives() throws {
        func height(_ m: NowChargeGraphModel?) -> CGFloat {
            UIHostingController(rootView: NowChargeGraph(model: m).environment(\.dynamicTypeSize, .large)).sizeThatFits(in: CGSize(width: 329, height: 2000)).height
        }
        let collecting = height(nil)
        XCTAssertGreaterThan(collecting, NowChargeGraph.plotHeight)
        XCTAssertEqual(height(try model(from: 15, to: 44, target: 80, minutes: 25, etaHours: 0.5)), collecting, accuracy: 0.5)
        // The first graph often comes before the battery has gained a percent.
        XCTAssertEqual(height(try model(from: 15, to: 15.2, target: 80, minutes: 2, etaHours: 0.5)), collecting, accuracy: 0.5, "no change yet")
        // A truck that sends no battery temperature.
        let bare = ChargeCurve.Series(soc: [0.0, 60, 120].map { .init(at: t0.addingTimeInterval($0), value: 15 + $0 / 100) }, power: [], packAvgC: [])
        let noPack = try XCTUnwrap(NowChargeGraphModel.make(series: bare, startPct: 15, nowPct: 16.2, target: 80, etaHours: nil, now: t0.addingTimeInterval(120)))
        XCTAssertEqual(height(noPack), collecting, accuracy: 0.5, "no battery temperature")
    }

    func testWithoutAPowerReadingTheNewCardStaysAndInventsNoFigure() throws {
        let iso = ISO8601DateFormatter().string(from: t0)
        let json = #"{"version":1,"at":"\#(iso)","connection":"live","state":"charging","failed_sleeps_6h":0,"charge":{"started_at":"\#(iso)","soc_start":15}}"#
        let now = try JSON.decoder().decode(NowSnapshot.self, from: Data(json.utf8))
        let input = NowSummary.Input(socPct: 15, rangeKm: 68, chargeTargetPct: 80, gear: "P", powerState: "ready", chargerState: "charging_active", chargerPowerKw: nil, at: t0, packKwh: 100, speedKph: nil)
        let clock = t0.addingTimeInterval(60)
        let summary = NowSummary(input: input, now: now, clock: clock)
        func slot(soft: Bool) -> NowSlotModel? {
            NowSlotModel.make(summary: summary, snapshot: now, session: nil, charge: nil, liveDrive: nil, fix: nil, home: nil, soft: soft, clock: clock)
        }
        let m = try XCTUnwrap(slot(soft: true))
        guard case .figures(let big, _, _, _, _) = m.content else { return XCTFail("figures") }
        XCTAssertEqual(big, "", "the card draws a dash in its place")
        XCTAssertFalse(m.spoken.contains("kilowatt") || m.spoken.contains("kW"), m.spoken)
        XCTAssertNil(slot(soft: false), "the older card keeps the picture")
    }

    func testAChargeThatHoldsItsPowerSaysPowerOnce() {
        XCTAssertEqual(NowChargeAnswer.powerNote(start: "11 kW", now: "11"), "Power")
        XCTAssertEqual(NowChargeAnswer.powerNote(start: "4.8 kW", now: "4.8"), "Power")
        XCTAssertEqual(NowChargeAnswer.powerNote(start: "226 kW", now: "101"), "Power · from 226 kW")
        XCTAssertEqual(NowChargeAnswer.powerNote(start: nil, now: "101"), "Power")
        XCTAssertEqual(NowChargeAnswer.powerNote(start: nil, now: nil), "Power")
    }

    // MARK: The figures that fit the screen

    func testTheCompactFiguresKeepEveryFigure() {
        let stats = [NowSlotModel.Stat(label: "Added", value: "+39.2 kWh", note: nil, estimated: false),
                     NowSlotModel.Stat(label: "Range added", value: "+123 mi", note: nil, estimated: true),
                     NowSlotModel.Stat(label: "Rate", value: "295 mi/h", note: nil, estimated: true),
                     NowSlotModel.Stat(label: "Elapsed", value: "25 min", note: nil),
                     NowSlotModel.Stat(label: "Cost so far", value: "$18.97", note: "billed by Rivian", estimated: false)]
        let split = NowSlotModel.compactFigures(stats, markEstimates: true)
        XCTAssertEqual(split.cells.map(\.label), ["Added", "Range added", "Cost so far"])
        XCTAssertEqual(split.line, "295 mi/h est. · 25 min so far")
        XCTAssertEqual(NowSlotModel.compactFigures(stats, markEstimates: false).line, "295 mi/h · 25 min so far", "under the heading Estimated so far no cell is marked again")
        // Price unknown: two cells, and the line stays.
        let noPrice = NowSlotModel.compactFigures(Array(stats.dropLast()), markEstimates: true)
        XCTAssertEqual(noPrice.cells.map(\.label), ["Added", "Range added"])
        XCTAssertNotNil(noPrice.line)
        XCTAssertNil(NowSlotModel.compactFigures([stats[0]], markEstimates: true).line)
    }

    func testParkedTheRangeLeadsWithTheLossSinceParking() {
        let a = NowParkedAnswer.make(range: "186 mi", change: "−1.7%", since: "since parked", line: "Full charge today 283 mi")
        XCTAssertEqual(a.label, "Range")
        XCTAssertEqual(a.big, "186 mi")
        XCTAssertEqual(a.sub, "−1.7% since parked")
        XCTAssertEqual(a.third, "Full charge today 283 mi")
        XCTAssertFalse(a.rangeUnderRing, "the range is not said twice")
        XCTAssertEqual(NowParkedAnswer.make(range: nil, change: nil, since: nil, line: nil).big, "–")
    }

    func testTheLossSaysItsOwnSpan() throws {
        func words(_ name: String, _ edit: (ParkedSeries) -> ParkedSeries = { $0 }) throws -> String {
            try XCTUnwrap(NowParkedGraphModel.make(series: edit(try Fixture.decode(ParkedSeries.self, "parked_series_\(name)")), nowPct: nil, metric: false)).sinceWords
        }
        XCTAssertEqual(try words("overnight"), "since parked")
        // Charged where it stands: the count starts at the charge's end, which is not when it parked.
        let charged = try Fixture.decode(ParkedSeries.self, "parked_series_charged")
        XCTAssertEqual(try words("charged"), "since \(try XCTUnwrap(charged.parkedSince).formatted(date: .omitted, time: .shortened))")
        // Parked for days: the window's loss is one day's, not the whole one.
        let days = try words("overnight") {
            ParkedSeries(version: $0.version, from: $0.from, to: $0.to, parkedSince: nil, parked: true, changePct: $0.changePct, points: $0.points, sleeps: $0.sleeps, wakes: $0.wakes, figures: $0.figures, projection: $0.projection)
        }
        XCTAssertEqual(days, "in 24 h")
    }

    // MARK: The card's words

    /// The whole charging card, `age` after its last reading.
    private func card(kw: Double?, age: TimeInterval = 5, startSoc: Double = 41, series: NowChargeSeriesModel? = nil) throws -> NowCard {
        let vehicle = try Fixture.decode([Vehicle].self, "vehicles")[0]
        let iso = ISO8601DateFormatter().string(from: t0)
        let start = ISO8601DateFormatter().string(from: t0.addingTimeInterval(-1500))
        let json = #"{"version":1,"at":"\#(iso)","connection":"live","state":"charging","failed_sleeps_6h":0,"charge":{"started_at":"\#(start)","soc_start":\#(startSoc)}}"#
        let now = try JSON.decoder().decode(NowSnapshot.self, from: Data(json.utf8))
        let input = NowSummary.Input(socPct: 59, rangeKm: 250, chargeTargetPct: 80, gear: "P", powerState: "ready", chargerState: "charging_active", chargerPowerKw: kw, at: t0, packKwh: 100, speedKph: nil)
        let clock = t0.addingTimeInterval(age)
        return NowCard(vehicle: vehicle, summary: NowSummary(input: input, now: now, clock: clock), clock: clock, v2: true, slotOn: true, snapshot: now,
                       tidy: true, chip: "Charging · 11 kW · done by 3:24 PM", chargeSeries: series ?? NowChargeSeriesModel())
    }

    func testTheCardSpeaksTheFinishTimeItShows() throws {
        let c = try card(kw: 11)
        XCTAssertTrue(c.spoken.contains("Reaches 80"), c.spoken)
        XCTAssertEqual(c.spoken.components(separatedBy: " left").count, 2, "the time left is said once: \(c.spoken)")
        XCTAssertEqual(c.shownChip, "Charging", "the power has its own line")
    }

    func testAChargerThatGivesNothingIsNotSaidToBeCharging() throws {
        for kw: Double? in [nil, 0] {
            let c = try card(kw: kw, startSoc: 59)
            XCTAssertNil(c.powerFigure.value, "nothing added yet: no 0 kW")
            XCTAssertEqual(c.chargeAnswer.sub, "Starting to charge…")
            XCTAssertEqual(c.chargeAnswer.label, "Range", "no finish time")
            XCTAssertEqual(c.chargeAnswer.third, "", "no \"when done\"; the line keeps its place")
            XCTAssertFalse(c.spoken.contains("Charging to") || c.spoken.contains("when done") || c.spoken.contains("Reaches"), c.spoken)
            XCTAssertEqual(c.spoken.components(separatedBy: "Starting to charge").count, 2, "said once: \(c.spoken)")
            XCTAssertFalse(c.spoken.contains("Rate,"), "no rate from a charger that gives nothing: \(c.spoken)")
        }
        XCTAssertTrue(try card(kw: 11).spoken.contains("Rate,"))
        XCTAssertNotEqual(try card(kw: 11).chargeAnswer.sub, "Starting to charge…")
    }

    func testAPausedChargeSaysSoAndShowsZero() throws {
        let c = try card(kw: 0)
        XCTAssertEqual(c.chargeAnswer.sub, "Paused, no power right now")
        XCTAssertEqual(c.shownChip, "Paused")
        XCTAssertEqual(c.powerFigure.value, "0")
        XCTAssertEqual(c.powerFigure.note, "Power")
        XCTAssertEqual(c.spoken.components(separatedBy: "Paused, no power").count, 2, "said once: \(c.spoken)")
        let silent = try card(kw: nil)
        XCTAssertEqual(silent.chargeAnswer.sub, "Paused, no power right now")
        XCTAssertNil(silent.powerFigure.value, "no power figure from the truck: no 0")
    }

    func testAPausedChargeKeepsItsEarlierPowerAndDropsTheGlow() throws {
        // 11 kW for 22 minutes, then nothing for the last 3.
        let start = t0.addingTimeInterval(-1500)
        let rows = (0...25).map { m in
            ChargeSample(at: start.addingTimeInterval(Double(m) * 60), batteryLevelPct: 41 + Double(min(m, 22)) * 0.8, chargerPowerKw: m <= 22 ? 11 : 0,
                         packTempAvgC: nil, packTempMinC: nil, packTempMaxC: nil)
        }
        let series = NowChargeSeriesModel()
        series.apply(rows, startedAt: start, now: t0)
        let paused = try card(kw: 0, series: series)
        let pts = paused.powerPoints
        XCTAssertGreaterThan(pts.count, 2)
        XCTAssertGreaterThan(try XCTUnwrap(pts.first).y, 0, "the earlier power is drawn")
        XCTAssertEqual(try XCTUnwrap(pts.last).y, 0, "and the line ends at zero")
        XCTAssertEqual(paused.liveKind, .none)
        XCTAssertFalse(paused.gaugeLive)
        let charging = try card(kw: 11, series: series)
        XCTAssertEqual(charging.liveKind, .charging)
        XCTAssertTrue(charging.gaugeLive)
        XCTAssertGreaterThan(try XCTUnwrap(charging.powerPoints.last).y, 0)
    }

    func testAnAgingChargeShowsItsLastPowerWithItsAge() throws {
        let c = try card(kw: 101, age: 300)
        XCTAssertEqual(c.powerFigure.value, "101")
        XCTAssertEqual(c.powerFigure.note, "Power · 5 min ago")
        XCTAssertNil(try card(kw: nil, age: 300).powerFigure.value, "no figure to show: no dash")
    }

    func testTheChipOfTheChargingCardDropsAFullBy() {
        XCTAssertEqual(NowCard.softChip("Charging · 11 kW · full by 3:24 PM"), "Charging · 11 kW")
    }

    func testTheAnswerIsSpokenAsItIsRead() {
        XCTAssertEqual(NowAnswer(label: "Arrive", big: "10:06", unit: "AM", sub: "22 mi to Test Depot", subQuiet: false, third: nil, rangeUnderRing: true).spoken, "Arrive 10:06 AM. 22 miles to Test Depot.")
        let parked = NowParkedAnswer.make(range: "186 mi", change: "−1.7%", since: "since parked", line: "Full charge today 283 mi").spoken
        XCTAssertFalse(parked.contains("186"), "the card has said the range: \(parked)")
        XCTAssertTrue(parked.contains("since parked") && parked.contains("Full charge today 283 miles"), parked)
    }

    func testAPausedChargerShowsNoOldPower() throws {
        let pts = [0.0, 60, 120, 180].map { ChargeCurve.Pt(at: t0.addingTimeInterval($0), value: 148) }
        let curve = ChargeCurve.Series(soc: pts.enumerated().map { .init(at: $1.at, value: 40 + Double($0)) }, power: pts, packAvgC: [])
        let m = try XCTUnwrap(NowChargeGraphModel.make(series: curve, startPct: 40, nowPct: 43, target: 80, etaHours: nil, powerKw: nil, now: t0.addingTimeInterval(240)))
        XCTAssertNil(m.powerNow)
        XCTAssertFalse(m.spoken.contains("148"), m.spoken)
    }

    func testTheMeasureLineRunsTheWholeWidthWhateverShareOfTheChargeHasPassed() {
        let size = CGSize(width: 200, height: 40)
        // A fast charge 45% of the way to its finish: the readings end at x 0.45 on the graph's time axis.
        let pts = stride(from: 0.0, through: 0.45, by: 0.05).map { NowChargeGraphModel.Pt(x: $0, y: 1 - $0) }
        let line = NowChargeMeasure.line(pts, in: size)
        XCTAssertEqual(line.first!.x, 2, accuracy: 0.01)
        XCTAssertEqual(line.last!.x, size.width - 6, accuracy: 0.01)
        XCTAssertTrue(line.allSatisfy { $0.y >= 5 - 0.01 && $0.y <= size.height - 5 + 0.01 })
        XCTAssertTrue(NowChargeMeasure.line([], in: size).isEmpty)
        XCTAssertEqual(NowChargeMeasure.line([.init(x: 0.3, y: 0.5)], in: size).count, 1, "one reading is a dot, not a crash")
    }
}
