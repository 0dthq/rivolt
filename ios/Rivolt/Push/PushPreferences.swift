import Foundation

/// The notification kinds a person can switch on or off, as the server stores
/// them per device. The web's Settings carries the same ones, in the same words.
/// The plug-in reminder and milestones are opt-in: off until turned on.
struct PushPreferences: Codable, Equatable {
    var onChargingDone = true
    var onPlugInReminder = false
    var onMilestones = false
    /// The left-open alert: off until the person turns it on, per iPhone. `leftOpenKnown` is false when the server did
    /// not send it (a server without it): the row is then hidden.
    var onLeftOpen = false
    var leftOpenKnown = false
    /// Charging at the peak rate: on until turned off (it needs off-peak hours set). `peakRateKnown` is false when the
    /// server did not send it (a server without it): the row is then hidden.
    var onPeakRate = false
    var peakRateKnown = false
    /// The evening before a saved trip the truck is short for: on until turned off, hidden without the server's field.
    var onTripTomorrow = false
    var tripTomorrowKnown = false

    init() {}

    /// A server that predates a kind leaves it out; it then keeps its default.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        onChargingDone = try c.decodeIfPresent(Bool.self, forKey: .onChargingDone) ?? true
        onPlugInReminder = try c.decodeIfPresent(Bool.self, forKey: .onPlugInReminder) ?? false
        onMilestones = try c.decodeIfPresent(Bool.self, forKey: .onMilestones) ?? false
        let left = try c.decodeIfPresent(Bool.self, forKey: .onLeftOpen)
        onLeftOpen = left ?? false
        leftOpenKnown = left != nil
        let peak = try c.decodeIfPresent(Bool.self, forKey: .onPeakRate)
        onPeakRate = peak ?? false
        peakRateKnown = peak != nil
        let trip = try c.decodeIfPresent(Bool.self, forKey: .onTripTomorrow)
        onTripTomorrow = trip ?? false
        tripTomorrowKnown = trip != nil
    }

    subscript(kind: PushKind) -> Bool {
        get {
            switch kind {
            case .chargingDone: return onChargingDone
            case .plugInReminder: return onPlugInReminder
            case .milestones: return onMilestones
            case .leftOpen: return onLeftOpen
            case .peakRate: return onPeakRate
            case .tripTomorrow: return onTripTomorrow
            }
        }
        set {
            switch kind {
            case .chargingDone: onChargingDone = newValue
            case .plugInReminder: onPlugInReminder = newValue
            case .milestones: onMilestones = newValue
            case .leftOpen: onLeftOpen = newValue
            case .peakRate: onPeakRate = newValue
            case .tripTomorrow: onTripTomorrow = newValue
            }
        }
    }
}

enum PushKind: CaseIterable, Identifiable {
    case chargingDone, peakRate, tripTomorrow, plugInReminder, milestones, leftOpen

    var id: Self { self }

    /// The web Settings' wording.
    var title: String {
        switch self {
        case .chargingDone: return "What a charge cost"
        case .peakRate: return "Charging at the peak rate"
        case .tripTomorrow: return "Trip tomorrow: not enough charge"
        case .plugInReminder: return "Plug-in reminder"
        case .milestones: return "Milestones"
        case .leftOpen: return "Left open"
        }
    }

    var help: String? {
        switch self {
        case .chargingDone:
            return "The cost, when a charge ends. Nothing is sent when Rivolt has no price for it."
        case .peakRate:
            return "A notification when the truck is charging at home at your highest rate, once per plug-in. Works once your home, your electricity rate and your off-peak hours are set."
        case .tripTomorrow:
            return "A notification the evening before a saved trip leaves, if the truck doesn't have the charge the plan needs. Works for a saved trip with a departure day and time."
        case .plugInReminder:
            return "One notification in the evening if the truck is parked at home, unplugged, and below the level you choose."
        case .milestones:
            return "A notification when you pass one, like your first 1,000 miles or your 100th charge. Off until you turn it on."
        case .leftOpen:
            return "A notification if a door, the frunk, the liftgate, the tailgate or the tonneau stays open for 15 minutes after the truck is parked and left. Not windows. It can be missed if the truck is offline, so never count on it to tell you the truck is closed. Off until you turn it on."
        default:
            return nil
        }
    }

    /// The field the server uses, for a one-switch update.
    var wireKey: String {
        switch self {
        case .chargingDone: return "on_charging_done"
        case .peakRate: return "on_peak_rate"
        case .tripTomorrow: return "on_trip_tomorrow"
        case .plugInReminder: return "on_plug_in_reminder"
        case .milestones: return "on_milestones"
        case .leftOpen: return "on_left_open"
        }
    }
}
