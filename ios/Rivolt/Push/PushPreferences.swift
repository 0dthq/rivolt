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
    /// The low-tire alert: on unless the person turns it off (the server's default), per iPhone. `tireLowKnown` is false when the server did not
    /// send it (a server without it): the row is then hidden.
    var onTireLow = false
    var tireLowKnown = false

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
        let tire = try c.decodeIfPresent(Bool.self, forKey: .onTireLow)
        onTireLow = tire ?? false
        tireLowKnown = tire != nil
    }

    subscript(kind: PushKind) -> Bool {
        get {
            switch kind {
            case .chargingDone: return onChargingDone
            case .plugInReminder: return onPlugInReminder
            case .milestones: return onMilestones
            case .leftOpen: return onLeftOpen
            case .tireLow: return onTireLow
            }
        }
        set {
            switch kind {
            case .chargingDone: onChargingDone = newValue
            case .plugInReminder: onPlugInReminder = newValue
            case .milestones: onMilestones = newValue
            case .leftOpen: onLeftOpen = newValue
            case .tireLow: onTireLow = newValue
            }
        }
    }
}

enum PushKind: CaseIterable, Identifiable {
    case chargingDone, plugInReminder, milestones, leftOpen, tireLow

    var id: Self { self }

    /// The web Settings' wording.
    var title: String {
        switch self {
        case .chargingDone: return "What a charge cost"
        case .plugInReminder: return "Plug-in reminder"
        case .milestones: return "Milestones"
        case .leftOpen: return "Left open"
        case .tireLow: return "Low tire pressure"
        }
    }

    var help: String? {
        switch self {
        case .chargingDone:
            return "The cost, when a charge ends. Nothing is sent when Rivolt has no price for it."
        case .plugInReminder:
            return "One notification in the evening if the truck is parked at home, unplugged, and below the level you choose."
        case .milestones:
            return "A notification when you pass one, like your first 1,000 miles or your 100th charge. Off until you turn it on."
        case .leftOpen:
            return "A notification if a door, the frunk, the liftgate, the tailgate or the tonneau stays open for 15 minutes after the truck is parked and left. Not windows. It can be missed if the truck is offline, so never count on it to tell you the truck is closed. Off until you turn it on."
        case .tireLow:
            return "A notification that repeats the truck's own low-pressure warning (or a possible puncture) when Rivolt sees it, after 30 minutes and only while the truck is in Park. It doesn't replace the truck's own warning, which you should always follow, and it can be missed if the truck is offline or asleep. On unless you turn it off."
        default:
            return nil
        }
    }

    /// The field the server uses, for a one-switch update.
    var wireKey: String {
        switch self {
        case .chargingDone: return "on_charging_done"
        case .plugInReminder: return "on_plug_in_reminder"
        case .milestones: return "on_milestones"
        case .leftOpen: return "on_left_open"
        case .tireLow: return "on_tire_low"
        }
    }
}
