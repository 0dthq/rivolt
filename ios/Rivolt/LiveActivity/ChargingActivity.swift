import ActivityKit
import Foundation

/// The charging Live Activity is gone: the Rivian app shows its own. Its attributes stay so that a card an earlier
/// version started can be ended (the widget extension no longer draws it).
struct ChargingActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {}
}

enum RetiredLiveActivity {
    /// Ends every card an earlier version left running. Ending it retires its push token; the server drops it when Apple says so.
    static func end() async {
        for activity in Activity<ChargingActivityAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
}
