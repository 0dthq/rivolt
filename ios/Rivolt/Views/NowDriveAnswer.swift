import Foundation
import CoreGraphics

/// Driving: with a destination in the truck's navigation, the arrival time leads ("Arrive" 10:06 AM, "22 mi to Work"); with none, the
/// range left leads, and says why once the truck has answered that none is set, and the layout stays the same so the card does not jump when a destination is set. The arrival time and the
/// distance are the truck's own; there is no battery level on arrival, because the truck sends none.
enum NowDriveAnswer {
    /// `destination` is nil with no trip, a trip without a position, or an old reading; `noTrip` only when the truck answered that it has none.
    /// `held`: the arrival is left out because the reading is old, and its second line keeps its place.
    static func make(destination: LiveDestination?, noTrip: Bool, held: Bool = false, range: String?, metric: Bool) -> NowAnswer {
        guard let d = destination else {
            return NowAnswer(label: "Range left", big: range ?? "–", unit: nil, sub: held ? "" : noTrip ? "No destination set in the truck" : nil, subQuiet: true, third: nil, rangeUnderRing: false)
        }
        let t = NowChargeAnswer.clockParts(d.eta)
        let left = d.figures(metric: metric).left
        let name = d.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let sub: String? = name.isEmpty ? left.map { "\($0) to go" } : (left.map { "\($0) to \(name)" } ?? "To \(name)")
        return NowAnswer(label: "Arrive", big: t.time, unit: t.mark, sub: sub, subQuiet: false, third: nil, rangeUnderRing: true)
    }

    /// The share of the way driven, by the clock, from the drive's start to the truck's arrival time.
    /// Nil with no start or arrival, a trip of under a minute, or an arrival time already past.
    static func progress(start: Date?, eta: Date?, clock: Date) -> CGFloat? {
        guard let start, let eta else { return nil }
        let whole = eta.timeIntervalSince(start)
        guard whole > 60, eta > clock else { return nil }
        return CGFloat(min(max(clock.timeIntervalSince(start) / whole, 0), 1))
    }

    /// "25 min to go", from the truck's own arrival time.
    static func toGo(eta: Date, clock: Date) -> String? {
        let min = Int((eta.timeIntervalSince(clock) / 60).rounded(.up))
        guard min > 0 else { return nil }
        return min < 60 ? "\(min) min to go" : "\(min / 60) h \(min % 60) min to go"
    }

    /// The drive mode, and the gear whenever it is not Drive (reverse, neutral, park), so nothing the old card's chips said is lost.
    static func legendNote(gear: String?, mode: String?) -> String? {
        var parts: [String] = []
        if let g = gear?.uppercased(), !g.isEmpty, g != "D" { parts.append(["R": "Reverse", "N": "Neutral", "P": "Park"][g] ?? g) }
        if let m = mode, !m.isEmpty { parts.append(NowSlotModel.driveModeWords(m)) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}
