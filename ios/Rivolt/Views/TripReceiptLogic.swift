import Foundation

/// What the trip receipt says, the web's `buildReceiptModel` (lib/tripReceipt.ts). The model is the privacy guarantee: built from the server's
/// receipt (areas and rounded figures, never a stored label or a coordinate) and carrying display text only, so nothing else can reach the painter.
struct TripReceiptModel: Equatable {
    struct Line: Equatable {
        var title: String
        var right: String
        var sub: String
        var subRight: String
    }

    struct Total: Equatable {
        var label: String
        var value: String
        /// A small line of its own under the value; only the cost has one.
        var note: String?
    }

    /// A there and back on the map: each segment's way ("out", "back" or ""), and the legend's two names.
    struct Ways: Equatable {
        let tags: [String]
        let out: String
        let back: String
    }

    var head: (String, String)
    var title: String
    var sub: String
    /// The route on a map, as the server cut it (polyline6); nil when it is not on the card.
    var map: [String]?
    var ways: Ways?
    var lines: [Line]
    var totals: [Total]
    var cost: Total?
    var big: (String, String)
    /// A small line under the large time.
    var bigNote: String?
    var footer: [String]
    /// The person chose to have places named: the map under the route names states and larger cities too (the web's mapNames).
    var mapNames = false

    static func == (a: Self, b: Self) -> Bool {
        a.head == b.head && a.title == b.title && a.sub == b.sub && a.map == b.map && a.ways == b.ways && a.lines == b.lines && a.totals == b.totals
            && a.cost == b.cost && a.big == b.big && a.bigNote == b.bigNote && a.footer == b.footer && a.mapNames == b.mapNames
    }

    /// Every word the card says, for tests and the preview's accessible label.
    var text: String {
        var words: [String] = [head.0, head.1, title, sub]
        if map != nil { words.append("Route map") }
        if let ways { words += [ways.out, ways.back] }
        for l in lines { words += [l.title, l.right, l.sub, l.subRight] }
        for t in totals { words += [t.label, t.value] }
        if let cost { words.append([cost.label, cost.value, cost.note].compactMap { $0 }.joined(separator: " ")) }
        words += [big.0, [big.1, bigNote].compactMap { $0 }.joined(separator: " ")]
        words += footer
        return words.joined(separator: "\n")
    }
}

enum TripReceiptLogic {
    /// What the image reveals, in plain words, for the parts that are really on it. The departure and the arrival are there in Full details only, and come first.
    static func says(_ p: ShareParts, _ r: TripReceipt?, full: Bool) -> String {
        let has = ShareParts.sentence([
            !full || r?.departAt == nil ? nil : "your departure day and time", !full || r?.totals.arriveAt == nil ? nil : "arrival time",
            p.name ? "the trip name as you saved it" : nil, p.exact ? "exact distances and times" : "distances and times", "charge levels",
            p.places ? "start and destination areas" : nil, p.places ? "chargers" : "charging stops", p.cost ? "estimated charging cost" : nil,
        ])
        let round = p.exact ? "" : " Distances and times near the start, the destination and your stops are rounded."
        let stops = p.places ? " Stops you added show only as an area." : ""
        let map = p.map ? " The map leaves out a few miles around home, the start, the destination and stops you added." : ""
        return "Shows \(has).\(round)\(stops)\(map)\(p.saysNot)"
    }

    /// No place, date or name: the file name says the kind and nothing else (DA R9).
    static let fileName = "rivolt-trip-plan.png"
    static let footer = ["Planned with Rivolt · rivolt.dev/app", "An estimate; real conditions change it.", "Not affiliated with Rivian."]

    /// Whole minutes: "1 h 27 min", "18 min".
    static func hmin(_ seconds: Double) -> String {
        let m = Int(seconds / 60 + 0.5)
        if m < 60 { return "\(m) min" }
        return "\(m / 60) h \(String(format: "%02d", m % 60)) min"
    }

    private static func pct(_ v: Double) -> String { "\(Int(v.rounded()))%" }

    /// Whole miles or kilometers, as the card shows them.
    private static func units(_ m: Double, metric: Bool) -> Int { Int((metric ? m / 1000 : m / 1609.344).rounded()) }

    /// A distance that rounds to nothing is "under one step" (the server rounds to 5), not "about 0".
    private static func dist(_ v: Int, rounded: Bool, metric: Bool) -> String {
        let unit = metric ? "km" : "mi"
        return v == 0 ? "< \(rounded ? 5 : 1) \(unit)" : "\(rounded ? "~" : "")\(v.formatted(.number.locale(Locale(identifier: "en_US")))) \(unit)"
    }

    /// The clock in a zone, always with the zone's short name: the leave time is in the start's zone and the arrival in the destination's, so a
    /// reader can reconcile the two with the total time.
    static func clock(_ date: Date, zone: TimeZone, locale: Locale) -> String {
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = zone
        f.setLocalizedDateFormatFromTemplate("jmmz")
        return f.string(from: date)
    }

    /// "Sat, Nov 21" where the trip starts; "" when the receipt has no departure.
    private static func leaveDay(_ r: TripReceipt, zone: TimeZone, locale: Locale) -> String {
        guard let d = r.departAt else { return "" }
        let f = DateFormatter()
        f.locale = locale
        f.timeZone = zone
        f.setLocalizedDateFormatFromTemplate("EEEMMMd")
        return f.string(from: d)
    }

    private static func money(_ n: Double, _ currency: String) -> String {
        n.formatted(.currency(code: currency).precision(.fractionLength(0)))
    }

    /// The charging cost of the plan as the card says it, always as an estimate; nil when the plan has none.
    static func costLine(_ c: TripCost?) -> TripReceiptModel.Total? {
        guard let c, let cur = c.currency, let lo = c.dcfcSpendLow ?? c.dcfcSpendHigh, let hi = c.dcfcSpendHigh ?? c.dcfcSpendLow, hi > 0 else { return nil }
        return .init(label: "Charging cost (estimate)", value: Int(lo.rounded()) == Int(hi.rounded()) ? money(hi, cur) : "\(money(lo, cur))–\(money(hi, cur))")
    }

    /// Some stops have a price and some don't (the web's `someUnpriced`): the amount leaves the others out. An older plan, with no basis, says nothing.
    static func someUnpriced(_ c: TripCost?) -> Bool {
        guard let c, c.estimateBasis != nil else { return false }
        return (c.pricedStops ?? 0) > 0 && (c.unpricedStops ?? 0) > 0
    }

    /// A part is on the card only when the person asked for it. The totals are the sums of the rows as shown, so the card adds up; the time on the
    /// right is the whole trip, leave to arrive. `name` is the saved name as it may be shared ("" when it may not).
    /// `full` is Full details: only then does the card say when the trip leaves and arrives.
    static func model(_ receipt: TripReceipt, name: String, vehicle: String, metric: Bool, parts: ShareParts, cost: TripCost?, full: Bool,
                      viewerZone: TimeZone = .current, locale: Locale = .current) -> TripReceiptModel {
        func battery(_ row: TripReceipt.Row) -> String { "\(pct(row.fromSoc)) → \(pct(row.toSoc))" }
        var r = receipt
        if !full {
            r.departAt = nil
            r.totals.arriveAt = nil
        }
        let startZone = r.departTz.flatMap(TimeZone.init(identifier:)) ?? viewerZone
        let places = parts.places
        let lines: [TripReceiptModel.Line] = r.rows.map { row in
            let dur = row.durS ?? 0
            switch row.kind {
            case "drive":
                let rounded = row.rounded == true
                return .init(title: "DRIVE · \(dist(units(row.distM ?? 0, metric: metric), rounded: rounded, metric: metric))", right: dur > 0 ? "\(rounded ? "~" : "")\(hmin(dur))" : "",
                             sub: places ? "\(row.from ?? "") → \(row.to ?? "")" : "", subRight: battery(row))
            case "charge":
                let kw = (row.maxKw ?? 0) > 0 ? " · \(Int((row.maxKw ?? 0).rounded())) kW" : ""
                return .init(title: "CHARGE\(kw)", right: hmin(dur), sub: places ? row.name ?? "" : "", subRight: battery(row))
            default:
                // An added stop: how long it lasts when the plan says so, and the battery only when it changes. The server's name is
                // "Stop · <area>"; without places it is a stop and nothing more, whatever the server called it.
                return .init(title: places ? row.name ?? "Stop" : "Stop", right: dur > 0 ? hmin(dur) : "", sub: "",
                             subRight: Int(row.fromSoc.rounded()) == Int(row.toSoc.rounded()) ? "" : battery(row))
            }
        }
        let t = r.totals
        let drives = r.rows.filter { $0.kind == "drive" }
        let rounded = drives.contains { $0.rounded == true }
        func seconds(_ kind: String) -> Double { r.rows.filter { $0.kind == kind }.reduce(0) { $0 + (($1.durS ?? 0) / 60).rounded() * 60 } }
        // Exact, the whole trip is the two clock times as shown, which leave out the seconds.
        var tripS = t.tripS ?? t.driveS + t.chargeS
        if parts.exact, let leave = r.departAt, let arrive = t.arriveAt {
            let span = ((arrive.timeIntervalSince1970 / 60).rounded(.down) - (leave.timeIntervalSince1970 / 60).rounded(.down)) * 60
            if span > 0 { tripS = span }
        }
        // A charge that takes longer than planned makes these the least they could be, in the words of the trip page.
        let longer = t.longer == true
        // The cost says it on a line of its own: beside its long label there is no room ("CA$110–CA$140").
        let orMore = longer ? " or more" : ""
        var totals: [TripReceiptModel.Total] = [
            .init(label: "Driving", value: "\(rounded ? "~" : "")\(hmin(seconds("drive")))"),
            .init(label: "Charging · \(t.stops) \(t.stops == 1 ? "stop" : "stops")", value: hmin(seconds("charge")) + orMore),
        ]
        if let arrive = t.arriveAt {
            let zone = r.tz.flatMap(TimeZone.init(identifier:)) ?? viewerZone
            totals.append(.init(label: "Arrive", value: "\(parts.exact ? "" : "~")\(clock(arrive, zone: zone, locale: locale))\(longer ? " or later" : "") · \(pct(t.arrivalSoc))"))
        }
        let way = places ? "\(r.start) → \(r.end)" : ""
        let day = leaveDay(r, zone: startZone, locale: locale)
        let title = [parts.name ? name : "", way, day].first { !$0.isEmpty } ?? "Trip plan"
        var sub = "Start with \(pct(r.startSoc))"
        if let leave = r.departAt {
            sub = "Leave \(title == day ? "" : "\(day) · ")\(clock(leave, zone: startZone, locale: locale)) · start with \(pct(r.startSoc))"
        }
        return TripReceiptModel(
            head: ("RIVOLT · TRIP PLAN", vehicle),
            title: title,
            sub: sub,
            map: parts.map && !(r.sketch ?? []).isEmpty ? r.sketch : nil,
            lines: !way.isEmpty && title != way ? [.init(title: "Route", right: "", sub: way, subRight: "")] + lines : lines,
            totals: totals,
            cost: parts.cost ? costLine(cost).map { TripReceiptModel.Total(label: $0.label, value: $0.value, note: longer || someUnpriced(cost) ? "or more" : nil) } : nil,
            big: (dist(drives.reduce(0) { $0 + units($1.distM ?? 0, metric: metric) }, rounded: rounded, metric: metric), "\(parts.exact ? "" : "~")\(hmin(tripS))"),
            bigNote: longer ? "or more" : nil,
            footer: footer,
            mapNames: parts.places)
    }

    /// The first cost estimate of a saved trip's plan, nil when it has none (or is a multi-day trip).
    static func cost(of trip: SavedTrip) -> TripCost? {
        trip.plan?.decoded(TripPlan.self)?.costs?.first
    }

    /// What to tell the person when the receipt could not be made. Never the server's own text.
    /// The server refused for good (a trip it cannot make a receipt of, or one too short): nothing the sheet offers can change that.
    static func isFinal(_ error: Error) -> Bool {
        if case APIError.server(let status, _, _) = error { return status == 409 || status == 422 }
        return false
    }

    static func failure(_ error: Error) -> String {
        if case APIError.server(let status, _, _) = error {
            if status == 409 { return "A receipt isn't available for this trip yet (multi-day trips and trips with no route line)." }
            if status == 422 { return "This trip is too short for a receipt." }
        }
        return "Couldn't make the receipt. Try again."
    }
}
