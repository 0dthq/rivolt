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
    /// The start of a saved trip that was planned from the truck.
    static let truckStart = "Where the truck was"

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

    /// What a saved trip says about the drive and this app has no control for: kept, and planned with.
    struct Settings: Equatable {
        var driveMode: String?
        var hasAdapter: Bool?
        var avoid: RoutePreferences?

        init(_ inputs: [String: JSONValue] = [:]) {
            if case .string(let m)? = inputs["drive_mode"], m == "EVERYDAY" || m == "DISTANCE" { driveMode = m }
            if case .bool(let a)? = inputs["has_adapter"] { hasAdapter = a }
            if case .object(let p)? = inputs["route_preferences"] {
                let r = RoutePreferences(avoidTolls: p["avoid_tolls"] == .bool(true), avoidFerries: p["avoid_ferries"] == .bool(true), avoidHighways: p["avoid_highways"] == .bool(true))
                if r.avoidTolls || r.avoidFerries || r.avoidHighways { avoid = r }
            }
        }

        /// The drive mode the person plans with: none set, or one that is no longer offered, is All-Purpose, as on the web.
        private static func mode(_ now: PlannerPrefs?) -> String { now?.driveMode == "DISTANCE" ? "DISTANCE" : "EVERYDAY" }

        /// "Planned as saved: avoiding tolls, Conserve drive mode.", for the plan they shaped: only those that differ from what the person has now
        /// in the Trip planner settings (`now`; nil: not known). Nil when none does. An adapter is only compared with one the person has set.
        func words(now: PlannerPrefs?) -> String? {
            var parts: [String] = []
            if let avoid {
                let roads = [avoid.avoidTolls ? "tolls" : nil, avoid.avoidFerries ? "ferries" : nil, avoid.avoidHighways ? "highways" : nil].compactMap { $0 }
                parts.append("avoiding \(roads.formatted(.list(type: .and)))")
            }
            if let driveMode, driveMode != Self.mode(now), let title = PlannerDefaultsForm.driveModes.first(where: { $0.value == driveMode })?.title { parts.append("\(title) drive mode") }
            if let hasAdapter, let mine = now?.hasAdapter, hasAdapter != mine { parts.append("\(hasAdapter ? "with" : "without") a Tesla NACS adapter") }
            return parts.isEmpty ? nil : "Planned as saved: \(parts.joined(separator: ", "))."
        }

        /// `inputs` with what `words` names as the person has it now.
        static func replaced(in inputs: [String: JSONValue], now: PlannerPrefs?) -> [String: JSONValue] {
            var o = inputs
            let saved = Settings(inputs)
            if saved.avoid != nil { o["route_preferences"] = nil }
            if let mode = saved.driveMode, mode != Self.mode(now) { o["drive_mode"] = .string(Self.mode(now)) }
            if saved.hasAdapter != nil, let mine = now?.hasAdapter { o["has_adapter"] = .bool(mine) }
            return o
        }
    }

    /// How the truck spends a night: this app's own values, or those saved for that place.
    struct Night: Equatable {
        var until = "08:00"
        var l2Kw = 0.0
        var maxSoc = 80.0
        var hookup: String?
        /// The saved entry, whole.
        var entry: JSONValue?
        /// "(leaving 06:30, charging to 95%)", for a night that isn't as this app sets one.
        var words: String {
            let parts = [until == "08:00" ? nil : "leaving \(until)", maxSoc == 80 ? nil : "charging to \(Int(maxSoc.rounded()))%"].compactMap { $0 }
            return parts.isEmpty ? "" : " (\(parts.joined(separator: ", ")))"
        }

        init(_ stay: OvernightCandidates.Candidate) { l2Kw = stay.l2Kw ?? 0 }

        /// The night a trip was saved with at the same place; nil when it had none there.
        init?(savedIn inputs: [String: JSONValue], at stay: OvernightCandidates.Candidate) {
            func here(_ v: JSONValue) -> [String: JSONValue]? { SavedTripLogic.isAt(v, stay.lat, stay.lon) }
            var o: [String: JSONValue]
            if case .array(let nights)? = inputs["overnight_settings"], let i = nights.firstIndex(where: { here($0) != nil }) {
                entry = nights[i]
                o = here(nights[i]) ?? [:]
            } else if case .array(let stops)? = inputs["extra_stops"], case .array(let flags)? = inputs["overnight_flags"],
                      zip(stops, flags).contains(where: { here($0) != nil && $1 == .bool(true) }) {
                o = ["until": "overnight_departure_local", "l2_kw": "overnight_l2_kw", "max_soc_pct": "max_overnight_soc_pct"].compactMapValues { inputs[$0] }
            } else { return nil }
            l2Kw = stay.l2Kw ?? 0
            if case .string(let u)? = o["until"], !u.isEmpty { until = u }
            if case .number(let k)? = o["l2_kw"] { l2Kw = k }
            if case .number(let m)? = o["max_soc_pct"] { maxSoc = m }
            if case .string(let h)? = o["hookup"], !h.isEmpty { hookup = h }
        }
    }

    /// The saved place `v` when it is at that spot.
    private static func isAt(_ v: JSONValue, _ lat: Double, _ lon: Double) -> [String: JSONValue]? {
        guard case .object(let o) = v, case .number(let la)? = o["lat"], case .number(let lo)? = o["lon"], abs(la - lat) < 1e-6, abs(lo - lon) < 1e-6 else { return nil }
        return o
    }

    /// The inputs of a trip. The truck's own charge is left empty (a re-plan reads it live, as the web's does); a charge the person
    /// typed is kept. `departure_at` is on the phone's clock, as every version reads it; `departure_local` and `departure_tz` say the same
    /// moment on the clock where the trip starts.
    static func inputs(origin: (lat: Double, lon: Double, label: String), destination: (lat: Double, lon: Double, label: String),
                       vias: [PlanVia] = [], stays: [OvernightCandidates.Candidate] = [], startingSoc: Double?, departure: TripDeparture?, timeZone: TimeZone = .current,
                       target: Double = TripPlanLogic.arrivalTargetPercent, base: [String: JSONValue] = [:]) -> JSONValue {
        // A place the trip was saved with keeps all it was saved with.
        var before = [base["origin"], base["destination"]].compactMap { $0 }
        if case .array(let s)? = base["extra_stops"] { before += s }
        func point(_ lat: Double, _ lon: Double, _ label: String) -> JSONValue {
            before.first { isAt($0, lat, lon) != nil } ?? Self.point(lat, lon, label)
        }
        var stops = vias.map { point($0.lat, $0.lon, $0.name) }, flags = vias.map { _ in JSONValue.bool(false) }
        let splits = TripPlanLogic.nightIndices(vias, origin: (origin.lat, origin.lon), stays: stays, destination: (destination.lat, destination.lon))
        for (n, (stay, split)) in zip(stays, splits).enumerated() {
            stops.insert(point(stay.lat, stay.lon, stay.name), at: split + n)
            flags.insert(.bool(true), at: split + n)
        }
        var o = base
        for k in ["overnight_flags", "max_overnight_soc_pct", "overnight_l2_kw", "overnight_departure_local", "overnight_settings", "departure_local", "departure_tz"] { o[k] = nil }
        o.merge([
            "origin": point(origin.lat, origin.lon, origin.label),
            "destination": point(destination.lat, destination.lon, destination.label),
            "extra_stops": .array(stops),
        ]) { $1 }
        // Written only when it says something else than what was saved.
        if o["target_soc"] == nil || (self.target(base) ?? TripPlanLogic.arrivalTargetPercent) != target { o["target_soc"] = .string(String(Int(target.rounded()))) }
        if o["starting_soc"] == nil || percent(base["starting_soc"]) != startingSoc { o["starting_soc"] = .string(startingSoc.map { String(Int($0.rounded())) } ?? "") }
        o.merge(departureInputs(departure, timeZone: timeZone)) { $1 }
        let nights = stays.map { Night(savedIn: base, at: $0) ?? Night($0) }
        if let night = nights.first {
            o["overnight_flags"] = .array(flags)
            o["max_overnight_soc_pct"] = .number(night.maxSoc)
            o["overnight_l2_kw"] = .number(night.l2Kw)
            o["overnight_departure_local"] = .string(night.until)
            o["overnight_settings"] = .array(zip(stays, nights).map { stay, night in
                night.entry ?? .object([
                    "lat": .number(stay.lat), "lon": .number(stay.lon), "until": .string(night.until), "l2_kw": .number(night.l2Kw), "max_soc_pct": .number(night.maxSoc),
                ])
            })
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
            if o["kind"] == .string("multiday") { return raw } // saved before: whole, with what this app does not read
            var out: [String: JSONValue] = ["kind": .string("multiday"), "days": days]
            for k in ["total", "simulated", "far_future"] { if let v = o[k] { out[k] = v } }
            return .object(out)
        }
        return plan?.raw
    }

    /// What `saved` has that would be gone with `inputs` and `plan` written over it, by name: its stops, its nights, and how a night was set.
    /// `settled`: the saved stops (by their place in `vias`) that are still there, moved or not, or that the person took out. Never told by name: every pin
    /// dropped on the map has the same one.
    static func losses(_ saved: SavedTrip, inputs: JSONValue?, plan: JSONValue?, settled: Set<Int> = []) -> [String] {
        struct Place { var name: String; var lat: Double; var lon: Double }
        func read(_ inputs: JSONValue?, _ plan: JSONValue?) -> (inputs: [String: JSONValue], nights: [Place], days: Int) {
            guard case .object(let o)? = inputs else { return ([:], [], 0) }
            var flags: [JSONValue] = [], nights: [Place] = [], days = 0
            if case .array(let f)? = o["overnight_flags"] { flags = f }
            if case .array(let all)? = o["extra_stops"] {
                for (i, s) in all.enumerated() {
                    guard flags.indices.contains(i), flags[i] == .bool(true), let p = place(s) else { continue }
                    nights.append(Place(name: p.name, lat: p.latitude, lon: p.longitude))
                }
            }
            if let trip = plan?.decoded(TripMultiday.self) {
                days = trip.days.count
                // A trip whose inputs do not say where its nights are.
                if nights.isEmpty {
                    nights = trip.days.filter { $0.overnight != nil }.map {
                        Place(name: $0.overnight?.name ?? $0.end?.label ?? "the stay", lat: $0.end?.latitude ?? .nan, lon: $0.end?.longitude ?? .nan)
                    }
                }
            }
            return (o, nights, days)
        }
        /// Those of `had` with no match of their own in `has`: by name only where a night's place isn't known.
        func gone(_ had: [Place], _ has: [Place]) -> [Place] {
            var left = has
            let away = had.filter { p in
                guard let i = left.firstIndex(where: { abs($0.lat - p.lat) < 1e-6 && abs($0.lon - p.lon) < 1e-6 }) else { return true }
                left.remove(at: i)
                return false
            }
            return away.filter { p in
                guard let i = left.firstIndex(where: { $0.name == p.name && (p.lat.isNaN || $0.lat.isNaN) }) else { return true }
                left.remove(at: i)
                return false
            }
        }
        func night(_ p: Place, _ inputs: [String: JSONValue]) -> Night? { Night(savedIn: inputs, at: .init(name: p.name, lat: p.lat, lon: p.lon)) }
        let had = read(saved.inputs, saved.plan), has = read(inputs, plan)
        // Days that couldn't be planned take their nights with them.
        let slept = Array(has.nights.prefix(max(has.days - 1, 0))), away = gone(had.nights, slept)
        var out = away.map { "the night at \($0.name)\(night($0, had.inputs)?.words ?? "")" }
        for p in had.nights where !away.contains(where: { $0.lat == p.lat && $0.lon == p.lon }) {
            guard let a = night(p, had.inputs), let b = slept.first(where: { $0.name == p.name }).flatMap({ night($0, has.inputs) }) else { continue }
            if (a.until, a.maxSoc, a.hookup) != (b.until, b.maxSoc, b.hookup) { out.append("the settings of the night at \(p.name)\(a.words)") }
        }
        return out + vias(had.inputs).enumerated().filter { !settled.contains($0.offset) }.map(\.element.name)
    }

    /// The question before a saved trip is written over with something of it gone.
    static func lossWords(_ losses: [String]) -> String {
        "It is saved with \(losses.formatted(.list(type: .and))), which the plan on screen doesn't have. To keep \(losses.count == 1 ? "it" : "them"), save this plan as a new trip."
    }

    /// What a saved trip opens as. Nil when its inputs or plan do not read (a trip from somewhere else): it is then shown by name only.
    struct Restored: Equatable {
        var origin: PlaceMatch
        var destination: PlaceMatch
        var plan: TripPlan
        var multiday: TripMultiday?
        var nights: [PlannedNight] = []
        /// The places it goes past, in order (its nights are not among them).
        var vias: [PlanVia] = []
        /// The saved inputs, whole.
        var inputs: [String: JSONValue] = [:]
        /// The charge to start with, when the person typed one.
        var startingSoc: Double?
        /// The arrival target it was planned with (the saved `target_soc`), when it has one.
        var target: Double?
        /// When it was saved to leave; nil for "now".
        var departure: TripDeparture?
    }

    static func restore(_ saved: SavedTrip) -> Restored? {
        guard case .object(let inputs)? = saved.inputs, let o = place(inputs["origin"]), let d = place(inputs["destination"]), let blob = saved.plan else { return nil }
        if case .object(let p) = blob, case .string("multiday")? = p["kind"] {
            guard let trip = blob.decoded(TripMultiday.self), let first = trip.days.first?.plan, first.best != nil else { return nil }
            return Restored(origin: o, destination: d, plan: first, multiday: trip, nights: nights(inputs, trip), vias: vias(inputs), inputs: inputs, startingSoc: percent(inputs["starting_soc"]), target: target(inputs), departure: departure(inputs))
        }
        guard let plan = blob.decoded(TripPlan.self), plan.best != nil else { return nil }
        return Restored(origin: o, destination: d, plan: plan, multiday: nil, vias: vias(inputs), inputs: inputs, startingSoc: percent(inputs["starting_soc"]), target: target(inputs), departure: departure(inputs))
    }

    /// The nights of a saved trip: the stops flagged as one, also those of days that couldn't be planned; else those its days name.
    private static func nights(_ inputs: [String: JSONValue], _ trip: TripMultiday) -> [PlannedNight] {
        let slept: [OvernightCandidates.Candidate] = trip.days.compactMap { day in
            guard let night = day.overnight, let la = day.end?.latitude, let lo = day.end?.longitude else { return nil }
            return .init(name: night.name ?? day.end?.label ?? "Stay", lat: la, lon: lo, l2Kw: night.l2Kw)
        }
        var flagged: [OvernightCandidates.Candidate] = []
        if case .array(let stops)? = inputs["extra_stops"], case .array(let flags)? = inputs["overnight_flags"] {
            flagged = zip(stops, flags).compactMap { stop, flag in flag == .bool(true) ? place(stop) : nil }.map { p in
                .init(name: p.name, lat: p.latitude, lon: p.longitude,
                      l2Kw: slept.first { abs($0.lat - p.latitude) < 1e-6 && abs($0.lon - p.longitude) < 1e-6 }?.l2Kw)
            }
        }
        return (flagged.isEmpty ? slept : flagged).map { PlannedNight(stay: $0) }
    }

    /// The saved stops that are not a night.
    static func vias(_ inputs: [String: JSONValue]) -> [PlanVia] {
        guard case .array(let stops)? = inputs["extra_stops"] else { return [] }
        var flags: [JSONValue] = []
        if case .array(let f)? = inputs["overnight_flags"] { flags = f }
        return stops.enumerated().compactMap { i, s in
            if flags.indices.contains(i), flags[i] == .bool(true) { return nil }
            return place(s).map { PlanVia(lat: $0.latitude, lon: $0.longitude, name: $0.name, key: i) }
        }
    }

    /// Every saved stop, the nights among them.
    static func stops(_ inputs: [String: JSONValue]) -> [PlaceMatch] {
        guard case .array(let stops)? = inputs["extra_stops"] else { return [] }
        return stops.compactMap(place)
    }

    /// The stops of a saved trip that are not a night.
    static func vias(of saved: SavedTrip?) -> [PlanVia] {
        guard case .object(let inputs)? = saved?.inputs else { return [] }
        return vias(inputs)
    }

    /// Which of `sent`, the stops a save was sent with, each stop of the trip it saved is (`PlanVia.key`), by where it is.
    static func keys(of saved: SavedTrip, sent: [PlanVia]) -> [Int?] {
        var left = sent
        return vias(of: saved).map { v in left.firstIndex { samePlace($0, v) }.flatMap { left.remove(at: $0).key } }
    }

    static func samePlace(_ a: PlanVia, _ b: PlanVia) -> Bool { abs(a.lat - b.lat) < 1e-6 && abs(a.lon - b.lon) < 1e-6 }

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

    /// A saved charge, "77" or 77.
    private static func percent(_ v: JSONValue?) -> Double? {
        let n: Double? = switch v { case .string(let s)?: Double(s); case .number(let d)?: d; default: nil }
        return n.flatMap { $0 > 0 && $0 <= 100 ? $0 : nil }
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
