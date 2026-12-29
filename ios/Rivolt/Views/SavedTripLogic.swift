import Foundation

/// Saving and reopening trips, with no view code so a test can see what is written. A saved trip is the web's shape, so each
/// side opens the other's: `inputs` has the origin and destination as `{lat, lon, label}`, the stops (a night is a stop flagged in
/// `overnight_flags`), and the settings; `plan` is the planner's answer as it came, or `{"kind":"multiday","days":[…]}`.
enum SavedTripLogic {
    /// Whether a saved trip offers Share (design key `trip_receipt`): never in the demo (the receipt is a POST the demo refuses, and the web
    /// hides it there too), and only where the server can make a receipt, so the entry is never a dead end.
    static func offersShare(designPreview: Set<String>, isDemo: Bool, plan: JSONValue?) -> Bool {
        designPreview.contains("trip_receipt") && !isDemo && receiptPossible(plan: plan)
    }

    /// The server (tripshare.Build) makes a receipt of a one-day plan whose first route carries its line (polyline6). A multi-day trip
    /// (`kind: multiday`) and a plan saved with no line (the router was off or out of time) get a 409 there, so the phone does not ask.
    static func receiptPossible(plan: JSONValue?) -> Bool {
        guard case .object(let p)? = plan else { return false }
        if case .string("multiday")? = p["kind"] { return false }
        guard case .array(let routes)? = p["Routes"], case .object(let first)? = routes.first,
              case .string(let line)? = first["Geometry"], !line.isEmpty else { return false }
        switch first["GeometryPrecision"] {
        case nil, .null?: return true
        case .number(let n)?: return n == 0 || n == 6
        default: return false
        }
    }

    static let suggestedNameMax = 60

    /// "Seattle to Spokane": the first part of each place's name, short enough for a name field.
    static func suggestedName(origin: String?, destination: String) -> String {
        func head(_ s: String) -> String { s.split(separator: ",").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? s }
        let to = head(destination)
        let name = origin.map { "\(head($0)) to \(to)" } ?? "To \(to)"
        return String(name.prefix(suggestedNameMax))
    }

    /// The saved name as it may go on a shared image, "" when it may not: a suggested name is made of the places picked, which can be a street
    /// address, and so can a name that still holds one of them (the web's shareableTripName, with this app's own suggestions too). The places may
    /// have changed since the name was made, so one that reads like a suggestion and has a number in it is left out whatever the places are now.
    static func shareableName(_ name: String, inputs: JSONValue?) -> String {
        guard case .object(let o)? = inputs else { return "" }
        func label(_ v: JSONValue?) -> String? {
            guard case .object(let p)? = v, case .string(let s)? = p["label"] else { return nil }
            return s
        }
        var labels = [label(o["origin"]), label(o["destination"])]
        if case .array(let stops)? = o["extra_stops"] { labels += stops.map(label) }
        var nights = 0
        if case .array(let flags)? = o["overnight_flags"] { nights = flags.filter { $0 == .bool(true) }.count }
        let from = shortPlace(labels[0]), to = shortPlace(labels[1])
        let web = !from.isEmpty && !to.isEmpty && from != to ? "\(from) to \(to)" : !from.isEmpty ? "\(from) round trip" : "My trip"
        var suggested: Set<String> = [web, nights > 0 ? "\(web) · \(nights + 1) days" : web]
        if let d = labels[1] { suggested.formUnion([suggestedName(origin: labels[0], destination: d), suggestedName(origin: nil, destination: d)]) }
        let lower = name.lowercased()
        let address = labels.map(shortPlace).contains { $0.contains(where: \.isNumber) && lower.contains($0.lowercased()) }
        // Compared as saved: a suggestion cut at a space loses it.
        func bare(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
        return suggested.map(bare).contains(bare(name)) || address || mayBeAnOldSuggestion(name) ? "" : name
    }

    /// "12 Example Street to Walsenburg", "To 12 Example Street", "12 Example Street round trip" (or "... round trip 2"), or one so long that it was cut before the "to".
    /// The "· 3 days" the web adds is no address.
    private static func mayBeAnOldSuggestion(_ name: String) -> Bool {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: #"\s*·\s*\d+ days\s*$"#, with: "", options: .regularExpression)
        guard n.contains(where: \.isNumber) else { return false }
        return n.range(of: #"(^|\s)to(\s|$)|\sround trip\b"#, options: [.regularExpression, .caseInsensitive]) != nil || n.count >= suggestedNameMax - 5
    }

    /// A place as it reads in a suggested name: the first part of the geocoder's full address (the web's shortPlace).
    static func shortPlace(_ label: String?) -> String {
        let l = (label ?? "").replacingOccurrences(of: #"\s*\(sample\)\s*$"#, with: "", options: [.regularExpression, .caseInsensitive]).trimmingCharacters(in: .whitespaces)
        if l.range(of: #"^(current vehicle position|parked truck(, last seen .*)?)$"#, options: [.regularExpression, .caseInsensitive]) != nil { return "Truck" }
        let head = l.split(separator: ",", omittingEmptySubsequences: false).first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
        return head.isEmpty ? l : head
    }

    private static func point(_ lat: Double, _ lon: Double, _ label: String) -> JSONValue {
        .object(["lat": .number(lat), "lon": .number(lon), "label": .string(label)])
    }

    /// The `datetime-local` text the web keeps a departure in: the phone's clock, no zone; empty means now.
    static func departureText(_ date: Date?, timeZone: TimeZone = .current) -> String {
        guard let date else { return "" }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "yyyy-MM-dd'T'HH:mm"
        return f.string(from: date)
    }

    /// The inputs of a trip. The truck's own charge is left empty (a re-plan reads it live, as the web's does); a charge the person
    /// typed is kept. `departure_at` is on the phone's clock, as every version reads it; `departure_local` and `departure_tz` say the same
    /// moment on the clock where the trip starts.
    static func inputs(origin: (lat: Double, lon: Double, label: String), destination: (lat: Double, lon: Double, label: String),
                       vias: [PlanVia] = [], stay: OvernightCandidates.Candidate?, startingSoc: Double?, departure: TripDeparture?, timeZone: TimeZone = .current,
                       target: Double = TripPlanLogic.arrivalTargetPercent) -> JSONValue {
        var stops = vias.map { point($0.lat, $0.lon, $0.name) }, flags = vias.map { _ in JSONValue.bool(false) }
        if let stay {
            let night = TripPlanLogic.nightIndex(vias, origin: (origin.lat, origin.lon), stay: (stay.lat, stay.lon), destination: (destination.lat, destination.lon))
            stops.insert(point(stay.lat, stay.lon, stay.name), at: night)
            flags.insert(.bool(true), at: night)
        }
        var o: [String: JSONValue] = [
            "origin": point(origin.lat, origin.lon, origin.label),
            "destination": point(destination.lat, destination.lon, destination.label),
            "extra_stops": .array(stops),
            "target_soc": .string(String(Int(target.rounded()))),
            "starting_soc": .string(startingSoc.map { String(Int($0.rounded())) } ?? ""),
        ]
        o.merge(departureInputs(departure, timeZone: timeZone)) { $1 }
        if let stay {
            let kw = stay.l2Kw ?? 0
            o["overnight_flags"] = .array(flags)
            o["max_overnight_soc_pct"] = .number(80)
            o["overnight_l2_kw"] = .number(kw)
            o["overnight_departure_local"] = .string("08:00")
            o["overnight_settings"] = .array([.object([
                "lat": .number(stay.lat), "lon": .number(stay.lon), "until": .string("08:00"), "l2_kw": .number(kw), "max_soc_pct": .number(80),
            ])])
        }
        return .object(o)
    }

    private static func departureInputs(_ departure: TripDeparture?, timeZone: TimeZone = .current) -> [String: JSONValue] {
        var o: [String: JSONValue] = ["departure_at": .string(departureText(departure?.at, timeZone: timeZone))]
        if let departure, let local = departure.local {
            o["departure_local"] = .string(local)
            if let zone = departure.zone { o["departure_tz"] = .string(zone.identifier) }
        }
        return o
    }

    /// The inputs of a trip still as it was opened: all it came with, also what this app has no control for. Only the departure is the
    /// screen's, as one that has passed is not saved again.
    static func inputs(opened: [String: JSONValue], departure: TripDeparture?) -> JSONValue {
        var o = opened
        for k in ["departure_local", "departure_tz"] { o[k] = nil }
        return .object(o.merging(departureInputs(departure)) { $1 })
    }

    /// The plan to keep: a two-day trip as the web keeps one (the days and totals as the planner answered), else the single plan as it came.
    static func planBlob(plan: TripPlan?, multiday: TripMultiday?) -> JSONValue? {
        if let raw = multiday?.raw, case .object(let o) = raw, let days = o["days"] {
            var out: [String: JSONValue] = ["kind": .string("multiday"), "days": days]
            for k in ["total", "simulated", "far_future"] { if let v = o[k] { out[k] = v } }
            return .object(out)
        }
        return plan?.raw
    }

    /// What to ask before a saved trip is written over by one with fewer nights or days; nil when none of them would go.
    static func nightsLost(_ saved: SavedTrip, inputs: JSONValue?, plan: JSONValue?) -> String? {
        func flagged(_ v: JSONValue?) -> Int {
            guard case .object(let o)? = v, case .array(let flags)? = o["overnight_flags"] else { return 0 }
            return flags.filter { $0 == .bool(true) }.count
        }
        func planned(_ v: JSONValue?) -> Int {
            guard case .object(let o)? = v, case .array(let days)? = o["days"] else { return 0 }
            return max(days.count - 1, 0)
        }
        let had = (flagged(saved.inputs), planned(saved.plan)), has = (flagged(inputs), planned(plan))
        guard has.0 < had.0 || has.1 < had.1 else { return nil }
        let was = max(had.0, had.1), now = min(has.0, has.1)
        return "It is saved with \(was) \(was == 1 ? "night" : "nights"). The plan on screen has \(now == 0 ? "none" : "\(now)"). To keep \(was == 1 ? "it" : "them"), save this plan as a new trip."
    }

    /// What a saved trip opens as. Nil when its inputs or plan do not read (a trip from somewhere else): it is then shown by name only.
    struct Restored: Equatable {
        var origin: PlaceMatch
        var destination: PlaceMatch
        var plan: TripPlan
        var multiday: TripMultiday?
        var stay: OvernightCandidates.Candidate?
        /// The places it goes past, in order (its nights are not among them).
        var vias: [PlanVia] = []
        /// The saved inputs, whole.
        var inputs: [String: JSONValue] = [:]
        /// The arrival target it was planned with (the saved `target_soc`), when it has one.
        var target: Double?
        /// When it was saved to leave; nil for "now".
        var departure: TripDeparture?
    }

    static func restore(_ saved: SavedTrip) -> Restored? {
        guard case .object(let inputs)? = saved.inputs, let o = place(inputs["origin"]), let d = place(inputs["destination"]), let blob = saved.plan else { return nil }
        if case .object(let p) = blob, case .string("multiday")? = p["kind"] {
            guard let trip = blob.decoded(TripMultiday.self), let first = trip.days.first?.plan, first.best != nil else { return nil }
            var stay: OvernightCandidates.Candidate?
            if let day = trip.days.first(where: { $0.overnight != nil }), let la = day.end?.latitude, let lo = day.end?.longitude {
                stay = .init(name: day.overnight?.name ?? day.end?.label ?? "Stay", lat: la, lon: lo, l2Kw: day.overnight?.l2Kw)
            }
            return Restored(origin: o, destination: d, plan: first, multiday: trip, stay: stay, vias: vias(inputs), inputs: inputs, target: target(inputs), departure: departure(inputs))
        }
        guard let plan = blob.decoded(TripPlan.self), plan.best != nil else { return nil }
        return Restored(origin: o, destination: d, plan: plan, multiday: nil, stay: nil, vias: vias(inputs), inputs: inputs, target: target(inputs), departure: departure(inputs))
    }

    /// The saved stops that are not a night.
    private static func vias(_ inputs: [String: JSONValue]) -> [PlanVia] {
        guard case .array(let stops)? = inputs["extra_stops"] else { return [] }
        var flags: [JSONValue] = []
        if case .array(let f)? = inputs["overnight_flags"] { flags = f }
        return stops.enumerated().compactMap { i, s in
            if flags.indices.contains(i), flags[i] == .bool(true) { return nil }
            return place(s).map { PlanVia(lat: $0.latitude, lon: $0.longitude, name: $0.name) }
        }
    }

    /// The saved departure. On the start's clock when it was saved with one (a picked time, so it keeps its reading if the zone's name is
    /// missing and gets known later); a trip saved without that names a moment on the phone's clock.
    static func departure(_ inputs: [String: JSONValue], phone: TimeZone = .current) -> TripDeparture? {
        func text(_ k: String) -> String? { if case .string(let s)? = inputs[k], !s.isEmpty { return s } else { return nil } }
        if let local = text("departure_local") {
            let zone = TripPlanLogic.zone(text("departure_tz"))
            if let at = TripDeparture.moment(local, in: zone ?? phone) { return TripDeparture(at: at, zone: zone, picked: true) }
        }
        return text("departure_at").flatMap { TripDeparture.moment($0, in: phone) }.map { TripDeparture(at: $0) }
    }

    /// The saved arrival target (a string like "20"), inside the server's range; nil when absent or unreadable.
    private static func target(_ inputs: [String: JSONValue]) -> Double? {
        guard case .string(let s)? = inputs["target_soc"], let v = Double(s), v.isFinite, TripPlanLogic.arrivalTargetRange.contains(v) else { return nil }
        return v
    }

    private static func place(_ v: JSONValue?) -> PlaceMatch? {
        guard case .object(let o)? = v, case .number(let la)? = o["lat"], case .number(let lo)? = o["lon"] else { return nil }
        var name = "Place"
        if case .string(let s)? = o["label"], !s.isEmpty { name = s }
        return PlaceMatch(name: name, latitude: la, longitude: lo, admin1: nil, country: nil)
    }

    /// What to tell the person when a trip couldn't be deleted.
    static func deleteFailure(_ error: Error) -> String {
        if case APIError.server(429, _, _) = error { return "That's a lot of deletes in a minute. Wait a little, then try again." }
        return UserFacingError.words(error)
    }

    /// What to tell the person when saving or opening failed. Never the server's own text.
    static func failure(_ error: Error) -> String {
        if case APIError.server(let status, _, _) = error {
            switch status {
            case 402: return ProCopy.savedTripsLimit()
            case 409: return "You already have a saved trip with that name. Choose another name, or update that one."
            case 413: return "This trip is too big to save."
            case 422: return "You have 100 saved trips. Delete one to save another."
            case 400: return "This trip couldn't be saved. Check the name."
            case 404: return "That saved trip is gone. Save this one as a new trip."
            default: break
            }
        }
        return TripPlanLogic.failure(error)
    }
}
