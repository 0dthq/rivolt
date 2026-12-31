import Foundation

/// The words and figures of the road trips list and the whole-trip page, with no view code so a test can see them. They follow the web's
/// (web/src/lib/wholeTrip.ts and pages/WholeTripPage.tsx).
enum WholeTripLogic {
    /// As many characters as the server keeps of a name.
    static let nameMax = 80
    /// Rows a day shows before "Show N more".
    static let dayRows = 6

    // MARK: Dates, distances and times

    /// "Oct 3 to Oct 7", in the phone's zone; one date when it is a day trip.
    static func dates(_ start: Date, _ end: Date, calendar: Calendar) -> String {
        var f = Date.FormatStyle(timeZone: calendar.timeZone).month(.abbreviated).day()
        f.calendar = calendar
        let a = start.formatted(f), b = end.formatted(f)
        return a == b ? a : "\(a) to \(b)"
    }

    static func dates(_ t: RoadTrip, calendar: Calendar) -> String { dates(t.startedAt, t.endedAt, calendar: calendar) }

    /// The days a way was driven, as the legend says them: "Oct 3", "Oct 3-5" or "Oct 30-Nov 2" (the web's wayDays).
    static func wayDays(_ t: WholeTrip, _ way: String) -> String {
        let read = DateFormatter(), say = DateFormatter()
        for f in [read, say] {
            f.locale = Locale(identifier: "en_US_POSIX")
            f.timeZone = TimeZone(identifier: "UTC")
        }
        read.dateFormat = "yyyy-MM-dd"
        say.dateFormat = "MMM d"
        let days = t.days.filter { d in d.driveIds.contains { t.directions[$0] == way } }.compactMap { read.date(from: $0.date).map(say.string) }
        guard let a = days.first, let b = days.last, a != b else { return days.first ?? "" }
        let month = b.split(separator: " ")[0]
        return "\(a)-\(a.hasPrefix(month + " ") ? String(b.split(separator: " ")[1]) : b)"
    }

    /// A way's name in a legend of a there and back, with its days when they are known.
    static func wayLabel(_ t: WholeTrip, _ way: String) -> String {
        [way == "out" ? "There" : "Back", wayDays(t, way)].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// A calendar day from the server (YYYY-MM-DD) as "Sat, Oct 3", never shifted by the phone's zone.
    static func dayLabel(_ date: String) -> String {
        guard let d = JSON.parseDate(date + "T12:00:00Z") else { return date }
        return d.formatted(Date.FormatStyle(timeZone: .gmt).weekday(.abbreviated).month(.abbreviated).day())
    }

    private static func whole(_ v: Double) -> String {
        v.formatted(.number.precision(.fractionLength(0)).rounded(rule: .toNearestOrAwayFromZero))
    }

    /// Whole miles or kilometres.
    static func distance(_ miles: Double, metric: Bool) -> String {
        "\(whole(metric ? miles * 1.609344 : miles)) \(metric ? "km" : "mi")"
    }

    /// "45 min", "2 h" or "2 h 5 min".
    static func minutes(_ min: Double) -> String {
        let m = max(0, Int(min.rounded()))
        if m < 60 { return "\(m) min" }
        return m % 60 == 0 ? "\(m / 60) h" : "\(m / 60) h \(m % 60) min"
    }

    static func kwh(_ v: Double) -> String { "\(NumberText.fixed(v, 0)) kWh" }

    static func efficiency(_ miPerKwh: Double?, metric: Bool) -> String? {
        miPerKwh.map { "\(NumberText.fixed(metric ? $0 * 1.609344 : $0, 2)) \(metric ? "km/kWh" : "mi/kWh")" }
    }

    static func length(_ t: WholeTrip) -> String {
        "\(t.days.count) \(t.days.count == 1 ? "day" : "days")\(t.inProgress ? " so far" : "")"
    }

    /// Under the title: the dates when the title is a name, else what this is.
    static func subtitle(_ t: WholeTrip, calendar: Calendar) -> String {
        t.trip.shownName == nil ? "Trip, \(length(t))" : "\(dates(t.trip, calendar: calendar)), \(length(t))"
    }

    // MARK: What a charge did (the server's own rule)

    static func hasMeteredEnergy(_ c: ActivityCharge) -> Bool { c.energyAddedKwh >= 0.05 }
    static func added(_ c: ActivityCharge) -> Bool { hasMeteredEnergy(c) || ActivityLogic.levelDelta(from: c.startSocPct, to: c.endSocPct) >= 1 }

    /// A charge whose energy count was lost and that nobody priced: its cost is unknown, not zero, and the server doesn't count it as unpriced.
    static func costUnknown(_ c: ActivityCharge) -> Bool {
        added(c) && !hasMeteredEnergy(c) && !(c.cost > 0) && c.costSourceEffective != "user" && c.costSourceEffective != "rivian"
    }

    /// How many of these charges have an unknown cost; nil while the charges aren't there. A session under a minute is counted by the trip but not
    /// listed: one missing from a loaded list has nothing to price.
    static func unknownCosts(_ ids: [String], charges: [String: ActivityCharge]?) -> Int? {
        if ids.isEmpty { return 0 }
        return charges.map { all in ids.compactMap { all[$0] }.filter(costUnknown).count }
    }

    // MARK: Cost

    /// The cost a trip or a day shows and what has to be said beside it. No figure when nothing on it has a price in the account's currency.
    struct Cost: Equatable {
        var text: String?
        var estimated: Bool
        var notes: [String]
        /// Every charge is known to be in the figure.
        var complete: Bool
    }

    static func cost(_ cost: Double, estimated: Double, unpriced: Int, currency: String, otherCurrency: Int = 0, noEnergy: Int? = 0) -> Cost {
        func n(_ count: Int, _ one: String, _ many: String) -> String { "\(count) \(count == 1 ? one : many)" }
        var notes: [String] = []
        if estimated > 0 { notes.append(estimated >= cost - 0.005 ? "Estimated" : "Includes \(NumberText.money(estimated, currency)) estimated") }
        if unpriced > 0 { notes.append(n(unpriced, "charge has no price", "charges have no price")) }
        if otherCurrency > 0 { notes.append(n(otherCurrency, "charge is in another currency", "charges are in another currency")) }
        if let noEnergy, noEnergy > 0 { notes.append(n(noEnergy, "charge has no energy recorded, so no price", "charges have no energy recorded, so no price")) }
        let complete = unpriced == 0 && otherCurrency == 0 && noEnergy == 0
        return Cost(text: cost > 0 || complete ? NumberText.money(cost, currency) : nil, estimated: estimated > 0, notes: notes, complete: complete)
    }

    static func chargeIDs(_ t: WholeTrip, code: String) -> Set<String> {
        Set(t.insights.filter { $0.code == code }.flatMap { $0.chargeIds ?? [] })
    }

    static func cost(_ t: WholeTrip, charges: [String: ActivityCharge]?) -> Cost {
        cost(t.trip.cost, estimated: t.days.reduce(0) { $0 + $1.estimatedCost }, unpriced: t.trip.unpricedSessions, currency: t.currency,
             otherCurrency: chargeIDs(t, code: "other_currency").count, noEnergy: unknownCosts(t.trip.chargeIds, charges: charges))
    }

    static func cost(_ d: WholeTrip.Day, of t: WholeTrip, charges: [String: ActivityCharge]?) -> Cost {
        let foreign = chargeIDs(t, code: "other_currency")
        return cost(d.cost, estimated: d.estimatedCost, unpriced: d.unpricedSessions, currency: t.currency,
                    otherCurrency: d.chargeIds.filter(foreign.contains).count, noEnergy: unknownCosts(d.chargeIds, charges: charges))
    }

    // MARK: The list

    /// "[Oct 3 to Oct 7 · ]516 mi · 2 fast charges[ · 1 with no price]"; what of the cost is estimated is a line of its own (`listEstimate`).
    static func listLine(_ t: RoadTrip, metric: Bool, calendar: Calendar) -> String {
        var parts: [String] = []
        if t.shownName != nil { parts.append(dates(t, calendar: calendar)) }
        parts.append(distance(t.miles, metric: metric))
        parts.append("\(t.fastSessions) fast \(t.fastSessions == 1 ? "charge" : "charges")")
        if t.unpricedSessions > 0 { parts.append("\(t.unpricedSessions) with no price") }
        return parts.joined(separator: " ·\u{00A0}") // The dot stays with what follows it, so no line ends with one.
    }

    /// "Includes $26.40 estimated" or "Estimated"; nil when none of the cost is.
    static func listEstimate(_ t: RoadTrip, currency: String) -> String? {
        let c = listCost(t, currency: currency)
        return c.estimated && t.cost > 0 ? c.notes.first : nil
    }

    static func listCost(_ t: RoadTrip, currency: String) -> Cost {
        cost(t.cost, estimated: t.cost * (t.estimatedShare ?? 0), unpriced: t.unpricedSessions, currency: currency)
    }

    /// How much earlier than the period the server is asked from: it lists the trips that began in a range, and one that began before the period and
    /// ended in it belongs to the period too (`endedIn` leaves out the others).
    private static let lookBack: TimeInterval = 60 * 86_400

    static func asked(_ r: (from: Date, to: Date, cut: Bool)) -> Date {
        r.cut ? r.from : min(r.from, max(r.from.addingTimeInterval(-lookBack), r.to.addingTimeInterval(-365 * 86_400)))
    }

    static func endedIn(_ list: RoadTripList, since: Date) -> RoadTripList {
        RoadTripList(currency: list.currency, trips: list.trips.filter { $0.endedAt >= since })
    }

    /// The server answers for at most 366 days: a longer period shows its last year.
    static func range(_ since: Date, _ until: Date, now: Date) -> (from: Date, to: Date, cut: Bool) {
        let to = min(until, max(now, since))
        let year: TimeInterval = 366 * 86_400
        return to.timeIntervalSince(since) > year ? (to.addingTimeInterval(-365 * 86_400), to, true) : (since, to, false)
    }

    // MARK: The page

    static func totals(_ t: WholeTrip, cost: Cost, metric: Bool) -> [KpiTile] {
        func tile(_ id: String, _ label: String, _ text: String, _ hint: String? = nil) -> KpiTile {
            KpiTile(id: id, label: label, value: text, unit: "", hint: hint)
        }
        let eff = t.trip.efficiencyMiPerKwh
        return [
            KpiTile(id: "distance", label: "Distance", value: whole(metric ? t.trip.miles * 1.609344 : t.trip.miles), unit: metric ? "km" : "mi", hint: nil),
            KpiTile(id: "energy", label: "Energy used", value: NumberText.fixed(t.trip.kwhUsed, 0), unit: "kWh", hint: nil),
            KpiTile(id: "efficiency", label: "Efficiency", value: eff.map { NumberText.fixed(metric ? $0 * 1.609344 : $0, 2) } ?? "—",
                    unit: eff == nil ? "" : metric ? "km/kWh" : "mi/kWh", hint: nil),
            tile("charging", "Charging time", minutes(t.chargingMin), t.fastMin > 0 ? "\(minutes(t.fastMin)) fast charging" : nil),
            tile("cost", "Charging cost", cost.text ?? (t.trip.unpricedSessions > 0 ? "No price yet" : "—"), cost.notes.isEmpty ? nil : cost.notes.joined(separator: ". ")),
        ]
    }

    /// The server's sentence, except where it carries a distance: that one is worded in the reader's unit.
    static func text(_ i: WholeTrip.Insight, metric: Bool) -> String {
        if i.code == "different_route", let miles = i.miles {
            return "Took a different route from the plan for about \(distance(miles, metric: metric))."
        }
        return i.detail
    }

    /// "249 mi · 104 kWh used · 2.39 mi/kWh · 42 min charging · 71% to 38%", without what isn't known.
    static func facts(_ d: WholeTrip.Day, metric: Bool) -> String {
        var out: [String] = []
        if d.miles > 0 { out.append(distance(d.miles, metric: metric)) }
        if d.kwhUsed > 0 { out.append("\(kwh(d.kwhUsed)) used") }
        if let e = efficiency(d.efficiencyMiPerKwh, metric: metric) { out.append(e) }
        if d.chargingMin > 0 { out.append("\(minutes(d.chargingMin)) charging") }
        if let a = d.startSoc, let b = d.endSoc { out.append("\(Int(a.rounded()))% to \(Int(b.rounded()))%") }
        return out.joined(separator: " · ")
    }

    /// A day's drives and the charges that did something, in the order they started.
    static func items(_ d: WholeTrip.Day, drives: [String: ActivityDrive], charges: [String: ActivityCharge]) -> [ActivityItem] {
        (d.driveIds.compactMap { drives[$0] }.map(ActivityItem.drive)
            + d.chargeIds.compactMap { charges[$0] }.filter { added($0) || $0.cost > 0 }.map(ActivityItem.charge))
            .sorted { $0.startedAt < $1.startedAt }
    }

    /// Failed plug-ins are one line that points at Charging trouble, not a row each.
    static func hasFailedPlugIns(_ d: WholeTrip.Day, of t: WholeTrip, charges: [String: ActivityCharge]) -> Bool {
        let trouble = Set(t.trouble.flatMap(\.chargeIds))
        return d.chargeIds.contains { id in trouble.contains(id) && charges[id].map { !added($0) } == true }
    }

    /// "At least 3 plug-ins failed": a floor, since several plug-ins can share one record.
    static func title(_ x: WholeTrip.Trouble) -> String {
        var parts: [String] = []
        if x.failedAtLeast > 0 { parts.append("At least \(x.failedAtLeast) \(x.failedAtLeast == 1 ? "plug-in" : "plug-ins") failed") }
        if x.cutOff > 0 { parts.append("\(x.cutOff) \(x.cutOff == 1 ? "session was" : "sessions were") cut off and started again") }
        return parts.joined(separator: ", ")
    }

    /// What worked in the end, from the time of day on: "the session at 11:20 AM, 66 kWh in 42 min."
    static func worked(_ w: WholeTrip.Trouble.Worked, calendar: Calendar) -> String {
        "the session at \(ActivityLogic.timeOfDay(w.startedAt, calendar: calendar)), \(w.kwh.map { "\(kwh($0)) in " } ?? "")\(minutes(w.minutes))."
    }

    enum PlanBeside: Equatable { case hidden, line(String), plans }

    static func plan(_ d: WholeTrip.Day) -> PlanBeside {
        switch d.planStatus {
        case "pro": return .hidden // said once, above the days
        case "continues": return .line("Part of the plan shown on an earlier day.")
        default: return d.plans.isEmpty ? .line("No plan was saved for this day.") : .plans
        }
    }

    /// The plan's figures without what they say about stops: they pair one session with one planned stop, so a session cut off and started again reads
    /// as an extra stop. "What stood out" counts stops by place and says it there.
    static func comparison(_ c: PlanVsActual.Comparison) -> PlanVsActual.Comparison {
        var out = c
        out.metrics = c.metrics?.filter { $0.metric != "dcfc_stops" }.map { m in
            var m = m
            m.reasons = m.reasons?.filter { $0.code != "extra_stop" && $0.code != "skipped_stop" }
            return m
        }
        return out
    }

    // MARK: Errors

    /// Why the name wasn't saved. Never the server's own text.
    static func nameFailure(_ error: Error) -> String {
        if case APIError.server(let status, let message, _) = error {
            // A server older than this app refuses the app this write, or has no such route.
            if status == 405 || status == 501 || status == 403 && message != APIError.termsRequiredMessage { return "This server needs an update before the app can rename trips." }
            if status == 404 { return "This trip has changed. Open it again from Activity." }
            if status == 400 { return "This name can't be used. Remove any special characters and save again." }
        }
        return "The name wasn't saved. Try again in a moment."
    }

    /// The name cut to what the server keeps, a character with several parts never cut in half.
    static func clipped(_ name: String) -> String {
        var out = name
        while out.unicodeScalars.count > nameMax { out.removeLast() }
        return out
    }
}
