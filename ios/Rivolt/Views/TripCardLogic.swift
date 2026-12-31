import Foundation

/// The share card of a whole trip (the web's lib/wholeTripCard.ts): the receipt image, with planned and actual time and arrival charge per day.
/// By default it names no place and carries no trip or plan name, map or coordinate, and distances are rounded to 5 and times to 5 minutes. The
/// person can add each of those parts. Rounded, the total is the sum of the days as shown; exact, it is the
/// trip's own distance, the same figure as on its page (the days, each rounded, can add up to a little more or less).
enum TripCardLogic {
    /// No place, date or name: the file name says the kind and nothing else.
    static let fileName = "rivolt-trip.png"
    static let footer = ["Recorded with Rivolt · rivolt.dev/app", "Not affiliated with Rivian."]

    /// What the image reveals, in plain words, for the parts that are really on it.
    static func says(_ p: ShareParts) -> String {
        let has = ShareParts.sentence([
            "the dates", p.name ? "name" : nil, p.exact ? "exact distances and times" : "rounded distances and times", "charge levels",
            p.places ? "start and furthest town" : nil, p.places ? "chargers" : nil, p.cost ? "charging cost" : nil,
        ])
        let map = p.map ? " The map leaves out a few miles around home, the start, the end and your stops, except fast chargers." : ""
        return "Shows \(has).\(map)\(p.saysNot)"
    }

    /// The parts that can really be on the image: the sentence under it must not promise or hide anything.
    static func shown(_ p: ShareParts, has: ShareParts, extras: TripCardExtras?) -> ShareParts {
        ShareParts(name: p.name && has.name,
                   places: p.places && extras.map { !$0.start.isEmpty || !$0.end.isEmpty || !$0.stops.isEmpty } ?? false,
                   map: p.map && !(extras?.segments ?? []).isEmpty, exact: p.exact, cost: p.cost && has.cost)
    }

    /// The parts that are on but not on the image: "places", "map", "places and map" or "".
    static func missing(_ p: ShareParts, shown: ShareParts) -> String {
        [p.places && !shown.places ? "places" : nil, p.map && !shown.map ? "map" : nil].compactMap { $0 }.joined(separator: " and ")
    }

    private static func pct(_ v: Double) -> String { "\(Int(v.rounded()))%" }

    static func model(_ t: WholeTrip, vehicle: String, metric: Bool, parts: ShareParts, extras: TripCardExtras?, cost: WholeTripLogic.Cost,
                      calendar: Calendar = .current) -> TripReceiptModel {
        let step = parts.exact ? 1.0 : 5.0
        let unit = metric ? "km" : "mi"
        func time(_ min: Double) -> String { TripReceiptLogic.hmin((min / step).rounded() * step * 60) }
        func dist(_ miles: Double) -> Int { Int(((metric ? miles * 1.609344 : miles) / step).rounded() * step) }
        func said(_ v: Int) -> String { v == 0 ? "< \(Int(step)) \(unit)" : "\(v.formatted(.number.locale(Locale(identifier: "en_US")))) \(unit)" }
        func planLine(_ c: PlanVsActual.Comparison, _ title: String, _ metric: String, _ word: (Double) -> String) -> [TripReceiptModel.Line] {
            guard let m = c.metrics?.first(where: { $0.metric == metric }), let planned = m.planned, let actual = m.actual else { return [] }
            return [.init(title: title, right: word(actual), sub: "Planned", subRight: word(planned))]
        }
        let places = parts.places ? extras : nil
        var compared = false, legShown = false
        var lines: [TripReceiptModel.Line] = []
        for (i, d) in t.days.enumerated() {
            var at: [String] = []
            for s in places?.stops ?? [] where d.chargeIds.contains(s.chargeId) && !at.contains(s.name) { at.append(s.name) }
            let charged: [TripReceiptModel.Line] = at.isEmpty ? [] : [.init(title: "Charged at", right: "", sub: at.joined(separator: ", "), subRight: "")]
            if d.miles <= 0 {
                if !at.isEmpty { lines += [.init(title: "DAY \(i + 1)", right: "", sub: "", subRight: "")] + charged }
                continue
            }
            // Only a plan the owner confirmed: a likely match may be another trip's.
            let plans = d.plans.filter { $0.status == "linked" }.compactMap(\.comparison).filter { $0.status != "in_progress" }
                .flatMap { planLine($0, "Time", "duration", time) + planLine($0, "Arrival charge", "arrival_soc", pct) }
            // A plan's time and arrival are for its whole leg, so a day that is still on that leg says where they are.
            let sub = d.planStatus == "continues" && legShown ? "Part of the plan above" : ""
            if d.planStatus != "continues" { legShown = !plans.isEmpty }
            if !plans.isEmpty { compared = true }
            lines += [.init(title: "DAY \(i + 1)", right: said(dist(d.miles)), sub: sub, subRight: "")] + plans + charged
        }
        var totals: [TripReceiptModel.Total] = [.init(label: "Energy used", value: "\(Int(t.trip.kwhUsed.rounded())) kWh")]
        if t.chargingMin > 0 { totals.append(.init(label: "Charging time", value: time(t.chargingMin))) }
        let estimate = !cost.estimated ? "" : cost.notes.first == "Estimated" ? " (estimate)" : " (part estimate)"
        let dates = WholeTripLogic.dates(t.trip, calendar: calendar)
        let name = parts.name ? t.trip.shownName : nil
        let kind = t.inProgress ? "Still on the way" : compared ? "Planned and actual" : "Distance by day"
        let from = places?.start ?? "", to = places?.end ?? ""
        let way = !from.isEmpty && !to.isEmpty && from != to ? "\(from) to \(to)" : from.isEmpty ? to : from
        let segments = parts.map ? extras?.segments ?? [] : []
        let tags = segments.isEmpty ? [] : extras?.ways ?? []
        let ways = tags.count == segments.count && tags.contains("out") && tags.contains("back")
            ? TripReceiptModel.Ways(tags: tags, out: WholeTripLogic.wayLabel(t, "out"), back: WholeTripLogic.wayLabel(t, "back")) : nil
        return TripReceiptModel(
            head: ("RIVOLT · TRIP", vehicle),
            title: name ?? dates,
            sub: name == nil ? kind : "\(dates) · \(kind)",
            map: segments.isEmpty ? nil : segments,
            ways: ways,
            lines: way.isEmpty ? lines : [.init(title: "Route", right: "", sub: way, subRight: "")] + lines,
            totals: totals,
            cost: parts.cost ? cost.text.map { .init(label: "\(cost.complete ? "Charging cost" : "Priced charges")\(estimate)", value: $0) } : nil,
            big: (said(parts.exact ? dist(t.trip.miles) : t.days.reduce(0) { $0 + dist($1.miles) }), "\(t.days.count) \(t.days.count == 1 ? "day" : "days")"),
            footer: footer,
            mapNames: parts.places)
    }
}
