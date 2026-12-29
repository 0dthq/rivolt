import Foundation

/// Which card Now draws, decided here and nowhere else: from what the truck does and what the graph's read has answered. How old the reading is
/// never changes the card, only what it may say (`NowSummary.isCurrent`: no power, no finish time, and how long ago it was read).
enum NowLayout: Equatable {
    /// The new cards: the graph, or its place while its read is out.
    case charging, driving, parked
    /// The older card: the design is off, or the read has answered and there is no line to draw.
    case older

    /// Each flag says that the state's graph has a line to draw or its read is still out.
    static func decide(doing: NowSnapshot.State, sleeping: Bool, charge: Bool, drive: Bool, parked: Bool) -> NowLayout {
        switch doing {
        case .charging: return charge ? .charging : .older
        case .driving: return drive ? .driving : .older
        case .parked, .plugged, .asleep: return parked ? .parked : .older
        case .unknown: return sleeping && parked ? .parked : .older
        }
    }
}

extension NowSummary {
    /// The reading may be spoken of as now: the frame is live and the truck's account is connected and recording.
    var isCurrent: Bool { presence == .live && freshness != .needsReconnect && freshness != .paused }

    /// The moment the figures are from: now for a current reading, else when the truck was last read.
    func asOf(_ clock: Date) -> Date { isCurrent ? clock : min(lastSeen ?? clock, clock) }
}

extension NowSnapshot {
    /// Both reads say driving, but not the same drive (the truck parked and left again while the screen was away). A new start soon after the
    /// earlier read is the same drive with the gear in P or N for a moment: its graph stays.
    static func anotherDrive(_ before: NowSnapshot?, _ after: NowSnapshot?) -> Bool {
        guard before?.state == .driving, after?.state == .driving, let a = before?.stateSince, let b = after?.stateSince else { return false }
        guard abs(b.timeIntervalSince(a)) > 120 else { return false }
        return before?.at.map { b.timeIntervalSince($0) > 300 } ?? true
    }
}
