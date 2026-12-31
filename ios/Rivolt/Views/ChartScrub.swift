import SwiftUI
import UIKit

/// A chart's touch that leaves the page's scroll alone: a sideways drag, or a finger held still, picks the moment under it; a swipe up or
/// down is the page's. The chart's own `chartXSelection` takes every drag that starts on it, so the page stood still under the finger.
struct ChartScrub: UIViewRepresentable {
    /// Where the finger is, from the view's leading edge; nil once it lifts.
    let touch: (CGFloat?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(touch: touch) }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        let pan = UIPanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.moved))
        pan.delegate = context.coordinator
        let hold = UILongPressGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.moved))
        hold.minimumPressDuration = 0.15
        view.addGestureRecognizer(pan)
        view.addGestureRecognizer(hold)
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { context.coordinator.touch = touch }

    /// Whether a drag that starts at this speed is the chart's.
    static func isSideways(_ velocity: CGPoint) -> Bool { abs(velocity.x) > abs(velocity.y) }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var touch: (CGFloat?) -> Void
        init(touch: @escaping (CGFloat?) -> Void) { self.touch = touch }

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer else { return true }
            return ChartScrub.isSideways(pan.velocity(in: pan.view))
        }

        @objc func moved(_ recognizer: UIGestureRecognizer) {
            switch recognizer.state {
            case .began, .changed: touch(recognizer.location(in: recognizer.view).x)
            default: touch(nil)
            }
        }
    }
}

extension EnvironmentValues {
    /// Whether charts take touches. Off for a picture rendered off screen: the renderer cannot draw a UIKit view and puts a sign in its place.
    @Entry var chartScrubs = true
}
