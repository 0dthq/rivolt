import Foundation

/// The words at the top of the Now card while charging or driving: the one answer first, the same shape in both.
struct NowAnswer: Equatable {
    /// The quiet line above the figure.
    let label: String
    /// The figure itself: a clock time without its AM/PM, or the range.
    let big: String
    /// "AM"/"PM" beside a clock time, set smaller; nil for a 24-hour clock and for the range.
    let unit: String?
    /// Empty (here and in `third`): the line is left out because the reading is old, and its place is kept, so the card does not move.
    let sub: String?
    /// The line under the figure is a note, not part of the answer.
    let subQuiet: Bool
    /// "343 mi when done".
    let third: String?
    /// The range sits under the ring, unless the range is the answer itself.
    let rangeUnderRing: Bool

    /// The answer for VoiceOver, in the order it is read on the card. When the range is the answer the card has already said it.
    var spoken: String {
        let head = rangeUnderRing ? [label, big, unit].compactMap { $0 }.joined(separator: " ") : nil
        return [head, sub, third].compactMap { $0 }.filter { !$0.isEmpty }.map { "\(SpokenText.words($0))." }.joined(separator: " ")
    }
}

/// Charging: with a finish time the truck is live for, that time leads ("Reaches 80% at" 10:11 AM, "30 min left"); without one, or while the
/// reading is old, the range leads and the layout stays the same. Nothing here is worked out anew: the finish time is the card's own
/// (`ChargeETA`), the range and the limit are the truck's.
enum NowChargeAnswer {
    /// `live` is false while the reading is old or the link is down: a finish time counted from now would then move on by itself, so it is not shown.
    /// An `offline` truck may have stopped charging since: nothing says that it still is.
    /// `idle` is the state in words while a live charger gives no power: it takes the place of "Charging to …", and no finish is named.
    /// `contact` is when an offline truck was last heard from, in words: it stands where the time left does.
    static func make(eta: ChargeETA.Result?, live: Bool, offline: Bool = false, idle: String? = nil, contact: String? = nil, limitPct: Double?, range: String?, whenDone: String?, clock: Date) -> NowAnswer {
        let limit = limitPct.map { Int($0.rounded()) }
        if let idle { return NowAnswer(label: "Range", big: range ?? "–", unit: nil, sub: idle, subQuiet: true, third: whenDone.map { _ in "" }, rangeUnderRing: false) }
        guard let eta, live, eta.minutes > 0 else {
            let sub = offline ? nil : limit.map { "Charging to \($0)%" }
            let held = !live && (limit != nil || eta != nil) ? "" : nil
            return NowAnswer(label: "Range", big: range ?? "–", unit: nil, sub: contact ?? sub ?? held, subQuiet: true, third: live ? whenDone : whenDone.map { _ in "" }, rangeUnderRing: false)
        }
        let t = clockParts(clock.addingTimeInterval(TimeInterval(eta.minutes) * 60))
        let label = limit.map { $0 < 100 ? "Reaches \($0)% at" : "Full at" } ?? "Done at"
        let left = "\(NowFormat.duration(TimeInterval(eta.minutes) * 60)) left\(eta.source == .truck ? "" : " (est.)")"
        return NowAnswer(label: label, big: t.time, unit: t.mark, sub: left, subQuiet: false, third: whenDone, rangeUnderRing: true)
    }

    /// "343 mi when done": the range at the limit, at today's distance per percent. Nil without the battery, the range or the limit.
    static func whenDone(socPct: Double?, rangeKm: Double?, limitPct: Double?, metric: Bool) -> String? {
        guard let soc = socPct, soc > 0, let km = rangeKm, let limit = limitPct else { return nil }
        let atLimit = km / soc * limit
        return "\(Int((metric ? atLimit : atLimit / 1.609344).rounded())) \(metric ? "km" : "mi") when done"
    }

    /// The words under the power: "Power · from 226 kW". A charge that holds its power (at home) says "Power" alone: the start would only repeat
    /// the figure above it. `start` and `now` are both rounded the way they are shown.
    static func powerNote(start: String?, now: String?) -> String {
        guard let start, let now, start != "\(now) kW" else { return "Power" }
        return "Power · from \(start)"
    }

    /// A clock time as its figures and its "AM"/"PM", so the mark can be set smaller.
    static func clockParts(_ date: Date) -> (time: String, mark: String?) {
        let parts = date.formatted(date: .omitted, time: .shortened).split(whereSeparator: { $0.isWhitespace })
        return (parts.first.map(String.init) ?? "", parts.count > 1 ? parts.dropFirst().joined(separator: " ") : nil)
    }

    /// The card's chip: "Charging · Rivian charger". The finish time is the card's answer and the power is on its own line under the graph, so
    /// neither is repeated; while that line is not drawn yet (the charge's first minutes) the chip keeps the power.
    static func chip(_ chip: String, charger: String?, powerOnGraph: Bool) -> String {
        var parts = NowCard.softChip(chip).components(separatedBy: " · ")
        if powerOnGraph, parts.count > 1 { parts = [parts[0]] }
        if let charger, !charger.isEmpty { parts.append(charger) }
        return parts.joined(separator: " · ")
    }
}
