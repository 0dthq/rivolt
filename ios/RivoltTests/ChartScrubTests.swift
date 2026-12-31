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

    func testAFingerOnTheChartSaysWhereItIsUntilItLifts() throws {
        var told: [CGFloat?] = []
        let host = UIHostingController(rootView: ChartScrub { told.append($0) }.frame(width: 200, height: 100))
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 200, height: 100))
        window.rootViewController = host
        window.isHidden = false
        host.view.layoutIfNeeded()
        func find(_ view: UIView) -> UIView? {
            view.gestureRecognizers?.contains { $0.delegate is ChartScrub.Coordinator } == true ? view : view.subviews.lazy.compactMap(find).first
        }
        let view = try XCTUnwrap(find(host.view), "the touch layer is on the chart")
        let recognizers = view.gestureRecognizers ?? []
        XCTAssertTrue(recognizers.contains { $0 is UIPanGestureRecognizer }, "a sideways drag")
        XCTAssertTrue(recognizers.contains { $0 is UILongPressGestureRecognizer }, "a finger held still")
        let coordinator = try XCTUnwrap(recognizers.compactMap { $0.delegate as? ChartScrub.Coordinator }.first)
        let finger = Finger()
        for (state, x) in [(UIGestureRecognizer.State.began, 40.0), (.changed, 90), (.ended, 90)] {
            finger.phase = state
            finger.at = CGPoint(x: x, y: 50)
            coordinator.moved(finger)
        }
        XCTAssertEqual(told, [40, 90, nil])
    }
}
