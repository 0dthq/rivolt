import Charts
import SwiftUI
import UIKit
import XCTest
@testable import Rivolt

/// The chart's own touch: what a finger on it tells the chart.
@MainActor
final class ChartScrubTests: XCTestCase {
    private final class Finger: UIPanGestureRecognizer {
        var at = CGPoint.zero
        var phase = UIGestureRecognizer.State.possible
        override var state: UIGestureRecognizer.State {
            get { phase }
            set { phase = newValue }
        }
        override func location(in view: UIView?) -> CGPoint { at }
    }

    /// The touch layer of the view in a window, and its coordinator.
    private func touchLayer(_ content: some View) throws -> (window: UIWindow, view: UIView, chart: ChartScrub.Coordinator) {
        let host = UIHostingController(rootView: content.frame(width: 200, height: 100).ignoresSafeArea())
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
        window.rootViewController = host
        window.isHidden = false
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
        func find(_ view: UIView) -> UIView? {
            view.gestureRecognizers?.contains { $0.delegate is ChartScrub.Coordinator } == true ? view : view.subviews.lazy.compactMap(find).first
        }
        let view = try XCTUnwrap(find(host.view), "the touch layer is on the chart")
        let coordinator = try XCTUnwrap(view.gestureRecognizers?.compactMap { $0.delegate as? ChartScrub.Coordinator }.first)
        return (window, view, coordinator)
    }

    private func drag(_ coordinator: ChartScrub.Coordinator, _ steps: [(UIGestureRecognizer.State, Double)]) {
        let finger = Finger()
        for (state, x) in steps {
            finger.phase = state
            finger.at = CGPoint(x: x, y: 50)
            coordinator.moved(finger)
        }
    }

    func testOnlyASidewaysDragIsTheCharts() {
        XCTAssertTrue(ChartScrub.isSideways(CGPoint(x: 300, y: 100)))
        XCTAssertTrue(ChartScrub.isSideways(CGPoint(x: -300, y: 100)))
        XCTAssertFalse(ChartScrub.isSideways(CGPoint(x: 100, y: -300)))
        // Either side of the diagonal, and on it.
        XCTAssertTrue(ChartScrub.isSideways(CGPoint(x: -110, y: -100)))
        XCTAssertFalse(ChartScrub.isSideways(CGPoint(x: -100, y: -110)))
        XCTAssertFalse(ChartScrub.isSideways(CGPoint(x: 100, y: 100)))
    }

    func testAChartReadsTheDateUnderTheFinger() throws {
        let start = Date(timeIntervalSince1970: 1_800_000_000)
        var told: [Double?] = []
        let selection = Binding<Date?>(get: { nil }, set: { told.append($0.map { $0.timeIntervalSince(start).rounded() }) })
        let chart = Chart { LineMark(x: .value("Time", start), y: .value("v", 1)) }
            .chartXScale(domain: start...start.addingTimeInterval(200))
            .chartXAxis(.hidden)
            .chartYAxis(.hidden)
            .chartScrub(selection)
        let layer = try touchLayer(chart)
        drag(layer.chart, [(.began, 50), (.changed, 150), (.changed, 260), (.changed, -30), (.ended, 150)])
        XCTAssertEqual(told, [50, 150, 200, 0, nil])
    }

    func testAFingerOnTheChartSaysWhereItIsUntilItLifts() throws {
        var told: [CGFloat?] = []
        let layer = try touchLayer(ChartScrub { told.append($0) })
        let view = layer.view
        let recognizers = view.gestureRecognizers ?? []
        XCTAssertTrue(recognizers.contains { $0 is UIPanGestureRecognizer }, "a sideways drag")
        XCTAssertTrue(recognizers.contains { $0 is UILongPressGestureRecognizer }, "a finger held still")
        drag(layer.chart, [(.began, 40), (.changed, 90), (.ended, 90)])
        XCTAssertEqual(told, [40, 90, nil])
    }
}
