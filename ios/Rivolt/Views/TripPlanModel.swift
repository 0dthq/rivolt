import Foundation
import Observation

/// The calls behind the planner screen, kept apart from `APIClient` so a test can see what is sent.
/// The chargers-along call, kept apart from `APIClient` so a test can see what is sent.
protocol ChargersAlongSource: Sendable {
    func chargersAlong(_ body: ChargersAlongRequest) async throws -> ChargersAlong
}

extension APIClient: ChargersAlongSource {}

protocol WhatIfSource: Sendable {
    func whatIf(_ body: WhatIfRequest) async throws -> WhatIfResponse
}

extension APIClient: WhatIfSource {}

protocol CorridorLayersSource: Sendable {
    func corridorLayers(_ body: CorridorLayersRequest) async throws -> CorridorLayers
}

extension APIClient: CorridorLayersSource {}

/// The layers the planner map can show along the route.
enum MapLayer: String, CaseIterable, Equatable {
    case chargers, medium, hotels, camps

    /// The layer for a server kind ("dcfc", "l2", "hotels", "camp"); nil for one this app does not know.
    init?(kind: String) {
        guard let layer = Self.allCases.first(where: { $0.kind == kind }) else { return nil }
        self = layer
    }

    var kind: String {
        switch self {
        case .chargers: return "dcfc"
        case .medium: return "l2"
        case .hotels: return "hotels"
        case .camps: return "camp"
        }
    }
    /// The chip's word: the same charger-type words as everywhere (Fast, Medium, Hotel, Camping).
    var title: String {
        switch self {
        case .chargers: return ChargerLabels.label(.fast)
        case .medium: return ChargerLabels.label(.medium)
        case .hotels: return ChargerLabels.label(.hotel)
        case .camps: return ChargerLabels.label(.camping)
        }
    }
}

protocol TripSource: Sendable {
    func planTrip(_ body: TripPlanRequest) async throws -> TripPlan
    func geocode(_ q: String, count: Int, near: (latitude: Double, longitude: Double)?) async throws -> [PlaceMatch]
    func vehicleState(id: String) async throws -> VehicleState
    func truckPosition(id: String) async throws -> TruckPosition
    func planStart(id: String) async throws -> PlanStart
    func planMultiday(_ body: TripMultidayRequest) async throws -> TripMultiday
    func tripZones(_ body: TripZonesRequest) async throws -> TripZones
    func overnightCandidates(_ body: OvernightCandidatesRequest) async throws -> OvernightCandidates
}

extension APIClient: TripSource {}

/// One outing: where from (the truck, unless a place is picked), where to, the charge to start with, and when to leave. Planning
/// asks the server, which asks Rivian, so it can take a few seconds and can be refused (Rivian to reconnect, an hourly allowance);
/// each is said in plain words and nothing is retried on its own. The answer shown is the server's own.
@MainActor
@Observable
final class TripPlanModel {
    enum PlanState: Equatable {
        case idle
        case planning
        case planned(TripPlan)
        case failed(String)
    }

    var destination: PlaceMatch?
    /// nil: where the truck is.
    var origin: PlaceMatch?
    var useTruckCharge = true
    var startingSoc = 80.0
    var leaveNow = true
    /// The charge to arrive with, asked of the planner (the web's "Target arrival SoC %"), starting at its 20.
    var arrivalTarget = TripPlanLogic.arrivalTargetPercent
    /// The target the plan on screen was made with, so its warning matches what was asked even if the control moves after.
    var plannedTarget: Double { shown.inputs?.target ?? TripPlanLogic.arrivalTargetPercent }
    /// When to leave, on the start's clock once its zone is known.
    private(set) var departure = TripDeparture(at: Date().addingTimeInterval(3600))
    /// The start `departure.zone` was found for (`startID`); nil before any answer.
    private var zoneFor: String?
    /// The zones found, by place; "" where the server names none.
    private var zones: [String: String] = [:]

    private(set) var vehicleID: String?
    private(set) var vehicleName: String?
    /// "R1T": the truck's model, which the trip receipt names (never the nickname).
    private(set) var vehicleModel: String?
    private var vehicleYear: Int?
    /// "Send to truck" for the trip on screen.
    let sending = SendTripModel()
    /// The truck's charge and pack right now, when known.
    private(set) var liveSoc: Double?
    private(set) var packKwh: Double?
    /// The trip on screen: which saved trip it is, its inputs, and the plan made from them. The form above it is only what Plan will ask next.
    private(set) var shown = ShownTrip()
    private enum Work: Equatable { case idle, planning, failed(String) }
    private var work = Work.idle
    var state: PlanState {
        switch work {
        case .planning: .planning
        case .failed(let words): .failed(words)
        case .idle: plan.map { .planned($0) } ?? .idle
        }
    }
    private(set) var results: [PlaceMatch] = []
    private(set) var searchMessage: String?
    private(set) var searching = false
    /// Which search owns `results`: a late answer from an older one is dropped.
    private var searchGeneration = 0
    /// Where the truck was when a search first needed it: places near it rank first until a start is chosen.
    private var truckNear: (latitude: Double, longitude: Double)?
    /// Where a plan from the truck starts, as the server decided when the screen opened; nil: not known (none, or not asked yet).
    private(set) var truckStart: PlanStart.Position?

    /// The two-day version of a long drive: choosing where to sleep, then the days.
    enum NightState: Equatable {
        case none
        case looking
        case choose([OvernightCandidates.Candidate])
        /// Hotels with no charger listed, offered only when none with one is in range (the answer keeps the OpenStreetMap credit).
        case chooseFallback(OvernightCandidates)
        case planning
        case planned(TripMultiday)
        case failed(String)
    }

    /// Looking for a night and choosing one; the days themselves are the trip's.
    private var nightStep = NightState.none
    var night: NightState { nightStep == .none ? shown.answer?.days.map { .planned($0) } ?? .none : nightStep }
    /// The charging stop (index in the plan's stops) a tap on the map pointed at; the list scrolls to it.
    var focusedStop: Int?
    /// Where the elevation chart's cursor is, 0 to 1 along the route (the map shows a dot there); nil: none. Cleared when the plan changes.
    var elevationCursor: Double?
    /// The road line of the plan on screen, once the map has it: the better path for finding a place to sleep.
    var roadLine: [RouteSnap.Coord] = []

    /// Fast chargers along the plan on screen, when the person asked to see them. `nil` until asked; the server may have no listing.
    enum AlongState: Equatable {
        case off
        case loading
        case shown([AlongCharger])
        case failed(String)
        case unavailable
    }

    /// The places the person added for the route to pass through (a charger picked on the map, or a saved trip's stops). They stay with the trip when
    /// it is planned again; a trip to another place starts with none.
    var vias: [PlanVia] { shown.inputs?.vias ?? [] }
    /// Where it sleeps on the way; they stay with it likewise.
    var nights: [PlannedNight] { shown.inputs?.nights ?? [] }
    /// Counts what was put on screen: an answer asked for before the newest is not shown.
    private var turn = 0
    /// The stops of a re-plan under way, so the map can draw its own line through them at once.
    var pendingVias: [PlanVia]? { updating ? pending?.vias : nil }
    /// A re-plan, for the turn it was asked in: once something else is on screen it is none of that trip's.
    private var pending: (turn: Int, vias: [PlanVia])?
    /// A place the person dropped a pin on (a long press): a pin and a callout with Add as a stop, until they add it or close it.
    private(set) var dropped: AlongCharger?
    /// A re-plan with a changed set of stops is under way: the old route stays on the map until the new one arrives.
    var updating: Bool { pending?.turn == turn }
    /// Said when the last change could not be planned (the route is unchanged).
    private(set) var updateProblem: String?

    private(set) var along = AlongState.off
    var chargers: [AlongCharger] { if case .shown(let c) = along { return c } else { return [] } }

    func toggleAlong(on: Bool, source: some ChargersAlongSource) async {
        guard on else { along = .off; if let f = focusedStop, f >= pinCount { focusedStop = nil; dropped = nil }; return }
        guard let route = plan?.best, along != .loading else { return }
        along = .loading
        do {
            along = .shown(try await source.chargersAlong(TripPlanLogic.alongRequest(route, roadLine: roadLine)).chargers)
        } catch {
            if Task.isCancelled { along = .off; return }
            if case APIError.server(404, _, _) = error { along = .unavailable } else { along = .failed(TripPlanLogic.failure(error)) }
        }
    }

    /// The last key given to a stop added here, past any place in a saved trip's list.
    private var newKey = 1_000_000

    /// Adds a charger picked on the map as a stop on the route, and plans again. The route on screen stays until the new one comes.
    func addVia(_ c: AlongCharger, source: some TripSource) async {
        var v = PlanVia(lat: c.lat, lon: c.lon, name: c.name ?? "Fast charger", entityID: nil)
        guard !vias.contains(where: { $0.id == v.id }) else { return }
        closeCallout()
        var next = vias
        // A saved stop put back is that one again: if it goes another way later, that is asked about.
        let gone = zip(shown.savedKeys, SavedTripLogic.vias(of: shown.saved)).first { key, saved in SavedTripLogic.samePlace(saved, v) && !vias.contains { $0.key == key } }
        newKey += 1
        v.key = gone?.0 ?? newKey
        // In an order of its own, or past nights, a new stop goes where the way is shortest.
        var i: Int?
        if let t = shown.inputs, t.customOrder || !t.nights.isEmpty, let start = t.start {
            i = TripPlanLogic.nightIndex(vias, origin: (start.lat, start.lon), stay: (v.lat, v.lon), destination: (t.end.lat, t.end.lon))
        }
        next.insert(v, at: i ?? vias.count)
        await replan(adding: next, takenOut: v.key.flatMap { shown.inputs?.takenOut.subtracting([$0]) }, source: source)
    }

    /// Plans the same trip again with the same stops (after a setting the planner reads changed, such as the preferred networks).
    func replanKeepingStops(source: some TripSource) async {
        if nightStep == .planning { updateProblem = "The night was still being planned. Plan the trip again to use the new setting."; return }
        await replan(adding: vias, source: source)
    }

    func removeVia(at i: Int, source: some TripSource) async {
        guard vias.indices.contains(i) else { return }
        var next = vias
        let out = next.remove(at: i).key
        await replan(adding: next, takenOut: out.flatMap { shown.inputs?.takenOut.union([$0]) }, source: source)
    }

    /// Moves one of the person's stops a place earlier (-1) or later (1) in the order the route visits them, and plans again.
    func reorderVia(at i: Int, by step: Int, source: some TripSource) async {
        guard let next = TripPlanLogic.moved(vias, at: i, by: step) else { return }
        await replan(adding: next, keepOrder: true, source: source)
    }

    /// The Trip planner settings as the person has them now; nil: not read (never in the demo).
    private var settingsNow: PlannerPrefs?
    /// They were asked for and couldn't be read.
    private var settingsUnread = false

    /// Read again each time the planner is shown and when Settings closes over it: they may have been changed meanwhile.
    func readSettingsNow(source: some PlannerPrefsSource) async {
        do {
            settingsNow = try await source.plannerPrefs()
            settingsUnread = false
        } catch {
            settingsUnread = settingsNow == nil && !Task.isCancelled && !(error is CancellationError)
        }
    }

    /// What the trip was saved with, the form doesn't show and the person has otherwise now, for the plan on screen (`SavedTripLogic.Settings.words`).
    var savedSettings: String? { shown.inputs.flatMap { SavedTripLogic.Settings($0.kept).words(now: settingsNow) } }

    /// Plans the same trip again with the person's own.
    func planWithoutSavedSettings(source: some TripSource) async {
        guard let kept = shown.inputs?.kept else { return }
        await replan(adding: vias, kept: SavedTripLogic.Settings.replaced(in: kept, now: settingsNow), asked: .settings, source: source)
    }

    /// The planner is at work on this trip's stops or its night: neither can be changed until it answers.
    var busy: Bool { updating || nightStep == .planning }

    /// What a re-plan is for, as its failure says it.
    private enum Change { case stop, oneDay, settings }

    /// Plans the same trip with another set of stops, keeping the plan on screen until the answer is in; if it cannot be planned, the plan and
    /// the stops stay as they were and the problem is said.
    private func replan(adding stops: [PlanVia], takenOut: Set<Int>? = nil, kept: [String: JSONValue]? = nil, keepOrder: Bool = false, asked change: Change = .stop,
                        source: some TripSource) async {
        guard var next = shown.inputs, let start = next.start, !busy, plan != nil else { return }
        updateProblem = nil
        let asked = turn, before = next.departure
        next.customOrder = keepOrder || next.customOrder
        next.vias = next.customOrder || !next.nights.isEmpty ? stops : TripPlanLogic.orderedVias(stops, along: roadLine)
        if let takenOut { next.takenOut = takenOut }
        if let kept { next.kept = kept }
        // From where another truck was, it stays that truck's trip.
        if next.origin != nil { next.truck = vehicleID }
        if change == .oneDay { next.nights = [] }
        // Planned from now: a departure that has passed is not this plan's.
        if let d = before, d.at <= Date() { next.departure = nil }
        pending = (asked, next.vias)
        defer { if pending?.turn == asked { pending = nil } }
        next.leaving = next.departure?.at ?? Date()
        do {
            let answer = try await ask(next, from: start, source: source)
            guard asked == turn else { return }
            guard let answer else {
                let how = switch change { case .stop: "with that stop"; case .oneDay: "in one day"; case .settings: "without the saved settings" }
                updateProblem = "The planner found no route \(how). The route is unchanged."
                return
            }
            turn += 1 // stays looked for along the route before are not for this one
            shown.inputs = next
            shown.answer = answer
            sending.clear()
            nightStep = .none
            leaveNowIfPassed(before)
            readOnStartClock()
            roadLine = []
            dropped = nil
            clearPreview()
        } catch {
            if Task.isCancelled || asked != turn { return }
            let what = switch change { case .stop: "That stop"; case .oneDay: "One day"; case .settings: "The trip without the saved settings" }
            updateProblem = "\(what) couldn't be planned: \(TripPlanLogic.failure(error)) The route is unchanged."
        }
    }

    /// The trip was planned from now because its departure `d` has passed: the form says so too, unless the person has set another.
    private func leaveNowIfPassed(_ d: TripDeparture?) {
        if let d, shown.inputs?.departure == nil, !leaveNow, departure.at == d.at { leaveNow = true }
    }

    // MARK: Send to truck

    /// The truck as the person knows it.
    var truckName: String { [vehicleName, vehicleModel].compactMap { $0 }.first { !$0.isEmpty } ?? "your truck" }

    /// Why a trip this account could send has no button; nil when it has one, or while that is still being read.
    var cantSend: String? {
        guard plan != nil, plan?.simulated != true, let vehicleID, sending.allowedFor == vehicleID else { return nil }
        if forAnotherTruck { return SendTripLogic.otherTruck }
        guard settingsUnread, needsAdapter, shown.made?.hasAdapter == nil else { return nil }
        return SendTripLogic.adapterUnknown
    }

    /// The plan on screen was made for a truck that is no longer the one picked: its charge, and maybe its start, are not this one's.
    private var forAnotherTruck: Bool { shown.inputs?.truck.map { $0 != vehicleID } ?? false }

    private var needsAdapter: Bool { PlannerDefaultsForm.askAdapter(modelYears: [vehicleYear]) }

    /// The one-day plan on screen as it can go to the truck; nil when there is none, or this account may not send.
    func tripToSend() -> TripToSend? {
        guard !planned2Days, let made = shown.made, let plan, plan.simulated != true, let route = plan.best else { return nil }
        return sendable(SendTripLogic.stops(route, places: made.places), made)
    }

    /// One day of the trip on screen, likewise.
    func tripToSend(day: TripMultiday.Day, of trip: TripMultiday) -> TripToSend? {
        guard plan != nil, let made = shown.made, trip.simulated != true, day.plan.simulated != true else { return nil }
        return sendable(SendTripLogic.stops(of: day, after: trip.days.first { $0.index == day.index - 1 }, known: made.places), made)
    }

    private func sendable(_ stops: [TripToSend.Stop], _ made: PlannedTrip) -> TripToSend? {
        guard let vehicleID, sending.allowedFor == vehicleID, !forAnotherTruck else { return nil }
        // Not known whether the person has one: no button, as it would go out as "none" (`cantSend`).
        if needsAdapter, made.hasAdapter == nil, settingsNow == nil { return nil }
        return SendTripLogic.trip(stops, from: made, hasAdapter: settingsNow?.hasAdapter, needsAdapter: needsAdapter)
    }

    /// Whether this account may send to the truck, and the settings a send goes with when they couldn't be read before.
    func checkSending(source: some SendTripSource & PlannerPrefsSource) async {
        guard let vehicleID else { return }
        await sending.check(vehicleID: vehicleID, source: source)
        if sending.allowedFor != nil, settingsNow == nil { await readSettingsNow(source: source) }
    }

    // MARK: Whose clock the departure is on

    /// Which start the form has: the place picked, or the truck.
    private var startID: String { origin.map { Self.pointID(($0.latitude, $0.longitude)) } ?? "truck" }
    private static func pointID(_ p: (lat: Double, lon: Double)) -> String { "\(p.lat),\(p.lon)" }
    private var startPoint: (lat: Double, lon: Double)? { origin.map { ($0.latitude, $0.longitude) } ?? truckStart.map { ($0.lat, $0.lon) } }
    /// Changes when the form's start does: the form looks the zone up again then.
    var startKey: String { "\(startID)|\(startPoint.map(Self.pointID) ?? "")" }

    /// The person set the date or the time.
    func pickDeparture(_ at: Date) {
        departure.at = at
        departure.picked = true
    }

    /// "start's time (MST)" beside the departure; nil on the phone's own clock, and while the zone is not known.
    var departureClockNote: String? { zoneFor == startID ? departure.clockNote() : nil }

    /// The zone at a place, asked once per place; nil when it isn't known (no answer, or a place with none).
    private func zone(at p: (lat: Double, lon: Double), source: some TripSource) async -> TimeZone? {
        let id = Self.pointID(p)
        if zones[id] == nil, let name = try? await source.tripZones(TripZonesRequest(points: [TripPoint(lat: p.lat, lon: p.lon)])).zones.first { zones[id] = name }
        return TripPlanLogic.zone(zones[id])
    }

    /// The form's start changed: its departure goes on the clock there, or back on the phone's when that isn't known.
    func lookUpStartZone(source: some TripSource) async {
        let key = startKey
        let found: TimeZone? = if let p = startPoint { await zone(at: p, source: source) } else { nil }
        guard key == startKey, !Task.isCancelled else { return }
        // The truck moved a little and the lookup failed: the clock it is on stands.
        if found == nil, zoneFor == startID, departure.zone != nil { return }
        departure = departure.on(found)
        zoneFor = startID
        readOnStartClock()
    }

    /// The start's zone got known for the form after the trip on screen was opened or planned. When the form still has that trip's departure, the
    /// trip's is on the same clock: nobody changed it.
    private func readOnStartClock() {
        guard let t = shown.inputs, let d = t.departure, d.zone == nil, let zone = departure.zone, departure == d.on(zone),
              origin?.latitude == t.origin?.latitude, origin?.longitude == t.origin?.longitude else { return }
        shown.inputs?.departure = departure
        shown.inputs?.leaving = departure.at
    }

    /// A plan came back and names its start's zone: the departure it was made for is on that clock, read there as the server did, and so is the
    /// form's when the person has not changed it since the tap.
    private func learnZone(_ name: String?, at p: (lat: Double, lon: Double), from: String, tapped: TripDeparture?) {
        if TripPlanLogic.zone(name) != nil { zones[Self.pointID(p)] = name }
        let zone = TripPlanLogic.zone(zones[Self.pointID(p)])
        if let sent = shown.inputs?.departure, sent.zone == nil {
            let read = sent.on(zone, now: .distantPast)
            shown.inputs?.departure = read
            shown.inputs?.leaving = read.at
        }
        guard startID == from else { return }
        if let plannedDeparture, let tapped, departure == tapped.on(departure.zone) {
            departure = plannedDeparture
        } else if departure.zone == nil {
            departure = departure.on(zone)
        }
        zoneFor = from
    }

    /// A saved trip's departure, when it is still to come. One that has passed is not planned or saved again: the form leaves now.
    private func openDeparture(_ ahead: TripDeparture?, at p: PlaceMatch) {
        leaveNow = ahead == nil
        departure = ahead ?? TripDeparture(at: Date().addingTimeInterval(3600))
        if let zone = departure.zone { zones[Self.pointID((p.latitude, p.longitude))] = zone.identifier }
        zoneFor = departure.zone == nil ? nil : startID
    }

    // MARK: What-if preview of adding a stop

    enum PreviewState: Equatable { case idle, loading, shown(WhatIfResponse), unavailable, limited, failed }
    private(set) var preview = PreviewState.idle
    /// The edited stretch of the preview (our own routing), drawn on the map in place of nothing until the planner's route replaces the plan.
    private(set) var previewLine: [RouteSnap.Coord] = []
    private var previewTask: Task<Void, Never>?

    /// A pin or charger was picked: after a pause of 300 ms, ask what adding it as a stop would do (one request in flight, the last one wins). No
    /// call to Rivian; the plan itself is only asked for when the stop is added.
    func schedulePreview(for c: AlongCharger, source: some WhatIfSource) {
        guard let route = plan?.best,
              let body = WhatIfLogic.addRequest(route, point: RouteSnap.Coord(lat: c.lat, lon: c.lon), line: roadLine, target: plannedTarget) else { clearPreview(); return }
        schedulePreview(body, source: source)
    }

    private func schedulePreview(_ body: WhatIfRequest, source: some WhatIfSource) {
        previewTask?.cancel()
        previewLine = []
        preview = .loading
        previewTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            do {
                let r = try await source.whatIf(body)
                guard !Task.isCancelled else { return }
                self?.preview = .shown(r)
                self?.previewLine = r.geometry.map { DriveRoute.decode($0, precision: 6) } ?? []
            } catch {
                guard !Task.isCancelled else { return }
                if case APIError.server(404, _, _) = error { self?.preview = .unavailable }
                else if case APIError.server(429, _, _) = error { self?.preview = .limited }
                else { self?.preview = .failed }
            }
        }
    }

    // MARK: Moving one of the person's own stops

    /// The stop being moved, and where the crosshair at the middle of the map has it now. The plan is asked for only on Done.
    private(set) var moving: PlanVia?
    private var movingAt = 0
    private(set) var moveTo: RouteSnap.Coord?

    func startMove(at i: Int) {
        guard plan != nil, !busy, vias.indices.contains(i) else { return }
        closeCallout()
        moving = vias[i]
        movingAt = i
        moveTo = nil
    }

    func cancelMove() {
        moving = nil
        moveTo = nil
        clearPreview()
    }

    /// The map's middle moved: the stop follows it, and after a pause the preview says what that would add.
    func moveCenter(_ c: RouteSnap.Coord, source: some WhatIfSource) {
        guard let v = moving else { return }
        moveTo = c
        guard let route = plan?.best, let body = WhatIfLogic.moveRequest(route, via: v, to: c, target: plannedTarget) else { clearPreview(); return }
        schedulePreview(body, source: source)
    }

    /// Done: plan the trip again with the stop at the crosshair (the one call to the planner; the preview was only an estimate).
    func confirmMove(source: some TripSource) async {
        guard let m = moving, let to = moveTo, vias.indices.contains(movingAt) else { cancelMove(); return }
        var next = vias
        next[movingAt] = PlanVia(lat: to.lat, lon: to.lon, name: m.name, entityID: nil, key: m.key)
        moving = nil
        moveTo = nil
        await replan(adding: next, source: source)
    }

    func clearPreview() {
        previewTask?.cancel()
        preview = .idle
        previewLine = []
    }

    // MARK: Map layers (corridor layers)

    /// The layer chips that are on. Each toggles on its own; all start off, as on the web, and with every one off there are no pins and no request.
    /// The Weather toggle on the map: on to begin with (the planner settings will set its default). The tags in the itinerary stay whatever it says.
    var weatherOn = true
    private(set) var layers: Set<MapLayer> = []
    /// Show only the fast chargers of the networks the person prefers (hotels and campgrounds are unaffected).
    private(set) var preferredOnly = false
    /// The slugs of the networks marked "Prefer in planner" in Settings.
    private(set) var preferredSlugs: Set<String> = []
    enum LayerState: Equatable { case idle, loading, shown, failed(String), unavailable }
    private(set) var layerState = LayerState.idle
    private(set) var layerPOIs: [CorridorPOI] = []
    private(set) var layerTotal = 0
    /// When the listing was built (the archive's date), not live; empty when unknown.
    private(set) var layerAsOf = ""

    func setPreferred(_ slugs: Set<String>) {
        preferredSlugs = slugs
        // "Preferred only" is on from the start in the person's settings: it takes hold once the networks are known (once, so a change on the map stays).
        if wantsPreferredOnly, !slugs.isEmpty {
            wantsPreferredOnly = false
            if layers.contains(.chargers) { preferredOnly = true }
        }
    }

    /// The Trip planner settings: read once, before the first search. They say which layers are on to begin with, whether "Preferred only" is, and
    /// how the search is made (distance from the route, hiding the first miles, the smallest fast charger). Where they cannot be read, or the server
    /// has none, the defaults stand and the search carries none of them.
    private(set) var plannerMap: PlannerMapSettings?
    private var prefsLoaded = false
    private var wantsPreferredOnly = false
    /// Whether the line the layers follow starts at the trip's own origin (the whole trip, or Day 1): only then are the first miles hidden.
    private var lineFromOrigin = true

    func loadPlannerPrefs(source: some PlannerPrefsSource) async {
        guard !prefsLoaded else { return }
        prefsLoaded = true
        guard let prefs = try? await source.plannerPrefs(), let m = PlannerMapSettings(prefs) else { return }
        plannerMap = m
        weatherOn = m.weatherOn
        layers = Set(m.layersOn.compactMap(MapLayer.init(kind:)))
        wantsPreferredOnly = m.preferredOnly
        if wantsPreferredOnly, !preferredSlugs.isEmpty, layers.contains(.chargers) { preferredOnly = true; wantsPreferredOnly = false }
    }

    /// A route arrived or changed: the settings first (once), then the search.
    func prepareLayers(source: some CorridorLayersSource & PlannerPrefsSource) async {
        await loadPlannerPrefs(source: source)
        await refreshLayers(source: source)
    }

    func setPreferredOnly(_ on: Bool) { preferredOnly = on && !preferredSlugs.isEmpty }

    func setLayer(_ layer: MapLayer, on: Bool, source: some CorridorLayersSource) async {
        if on { layers.insert(layer) } else { layers.remove(layer) }
        if layer == .chargers, !on { preferredOnly = false }
        await refreshLayers(source: source)
    }

    /// Searches along the plan's route for the layers that are on (none is on from the start): called when a route arrives or changes. Nothing is
    /// asked when every layer is off.
    func reloadLayers(source: some CorridorLayersSource) async {
        await refreshLayers(source: source)
    }

    /// Counts the layer searches: only the latest one's answer is shown, so a slow search along an older line can't land over a newer one.
    private var layerSearch = 0

    private func refreshLayers(source: some CorridorLayersSource) async {
        if let f = focusedStop, f >= pinCount { focusedStop = nil; dropped = nil }
        layerSearch += 1
        let search = layerSearch
        guard !layers.isEmpty else { layerPOIs = []; layerState = .idle; return }
        guard let route = plan?.best else { layerPOIs = []; layerState = .idle; return }
        layerState = .loading
        let line = TripPlanLogic.thin(corridorLine, to: 1500).map { [$0.lat, $0.lon] }
        let body = LayerSearch.request(path: line.count >= 2 ? line : TripPlanLogic.path(route), kinds: layers.map(\.kind).sorted(), settings: plannerMap, startsAtOrigin: lineFromOrigin)
        do {
            let answer = try await source.corridorLayers(body)
            guard search == layerSearch else { return }
            layerPOIs = answer.pois
            layerTotal = answer.total
            layerAsOf = answer.asof ?? ""
            layerState = .shown
        } catch {
            guard search == layerSearch else { return }
            if Task.isCancelled { layerState = .idle; return }
            if case APIError.server(404, _, _) = error { layerState = .unavailable } else { layerState = .failed(TripPlanLogic.failure(error)) }
        }
    }

    /// The layer's stations as map pins: a fast charger of a preferred network drawn prominent; with "Preferred only" the other fast chargers
    /// are left out.
    var layerMarkers: [AlongCharger] {
        layerPOIs.compactMap { p in
            let kinds = p.kinds ?? []
            let isCharger = kinds.contains("dcfc") || kinds.contains("l2")
            let isPreferred = p.networkSlug.map { preferredSlugs.contains($0) } ?? false
            if preferredOnly, isCharger, !kinds.contains("hotels"), !kinds.contains("camp"), !isPreferred { return nil }
            // A Level 2 station that is not DC is a Medium pin; a hotel or campground keeps its own.
            let kind = kinds.contains("camp") ? "camp" : kinds.contains("hotels") ? "hotel" : kinds.contains("dcfc") ? "dcfc" : "l2"
            return AlongCharger(lat: p.lat, lon: p.lon, name: p.name, isDCFC: p.isDCFC, maxPowerKW: p.maxPowerKW, evNetwork: p.evNetwork,
                                kind: kind, preferred: isPreferred, offKm: p.offKm, networkName: p.networkName)
        }
    }

    /// How many pins the map draws for stops: the charging stops, then the person's own (the markers are numbered after them).
    private var pinCount: Int {
        if case .planned(let trip) = night { return PlanRouteLogic.pinCount(days: trip.days) }
        return (plan?.best?.chargingStops.filter { $0.latitude != nil && $0.longitude != nil }.count ?? 0) + vias.count
    }

    /// Both days' road lines of a two-day trip (from the days map), what the layers are searched along then.
    private(set) var dayLines: [RouteSnap.Coord] = []

    /// The line the layers follow: a two-day trip's both days, else the plan's road line.
    private var corridorLine: [RouteSnap.Coord] {
        if case .planned(let trip) = night {
            if dayLines.count >= 2 { return dayLines }
            return trip.days.compactMap(\.plan.best).flatMap { PlanRouteLogic.places($0) }
        }
        return roadLine
    }

    /// The one-route map found its road line: kept for the overnight search and the callouts, and the layers (when on) are searched again along it.
    /// The same line again asks nothing.
    func setRoadLine(_ line: [RouteSnap.Coord], source: some CorridorLayersSource) async {
        guard line != roadLine else { return }
        roadLine = line
        if !layers.isEmpty { await refreshLayers(source: source) }
    }

    /// The days map found its road lines: the layers (when on) are searched again along the whole trip.
    func setDayLines(_ line: [RouteSnap.Coord], startsAtOrigin: Bool = true, source: some CorridorLayersSource) async {
        guard line != dayLines || startsAtOrigin != lineFromOrigin else { return }
        dayLines = line
        lineFromOrigin = startsAtOrigin
        if !layers.isEmpty { await refreshLayers(source: source) }
    }

    /// The chargers along the route, then a dropped pin: the pins the map draws after the stops.
    /// The pins past the stops: the older fast-charger list when it was asked for (the list-first plan screen), else the layers that are on.
    private var shownAlong: [AlongCharger] { chargers.isEmpty ? layerMarkers : chargers }

    var markers: [AlongCharger] { shownAlong + (dropped.map { [$0] } ?? []) }

    /// The charger (or dropped pin) a tap on the map picked, if the focus is past the stops.
    var pickedCharger: AlongCharger? {
        guard let f = focusedStop else { return nil }
        let j = f - pinCount
        return markers.indices.contains(j) && j >= 0 ? markers[j] : nil
    }

    /// A long press on the map: a pin there, picked, with its callout. Nothing is planned until the person adds it.
    func dropPin(lat: Double, lon: Double) {
        guard plan != nil, !updating else { return }
        dropped = AlongCharger(lat: lat, lon: lon, name: PlanSheetLogic.droppedName)
        focusedStop = pinCount + shownAlong.count
    }

    func closeCallout() {
        focusedStop = nil
        dropped = nil
        clearPreview()
    }
    /// The ends to name over the plan on screen.
    var shownOrigin: PlaceMatch? { shown.inputs == nil ? origin : shown.inputs?.origin }
    var shownDestination: PlaceMatch? { shown.inputs?.destination ?? destination }
    /// The stay the two-day version was planned around.
    var chosenStay: OvernightCandidates.Candidate? { shown.inputs?.nights.first?.stay }
    /// The departure the plan on screen was made for, and what a save keeps; nil for "now".
    var plannedDeparture: TripDeparture? { shown.inputs?.departure }

    var plan: TripPlan? { work == .idle ? shown.answer?.plan : nil }

    /// The plan on screen was made from what the form says now. Only then is it saved.
    var upToDate: Bool {
        guard let t = shown.inputs, plan != nil, !busy else { return false }
        func spot(_ p: PlaceMatch?) -> TripInputs.Point? { p.map { .init(lat: $0.latitude, lon: $0.longitude) } }
        return spot(destination) == t.end && spot(origin) == spot(t.origin) && (useTruckCharge ? nil : startingSoc) == t.soc && arrivalTarget == t.target
            && (leaveNow ? nil : departure.at) == t.departure?.at
    }

    /// The truck to plan for: the one picked on Now, as on the other screens.
    func loadTruck(source: some TripSource, vehicles: [Vehicle], chosen: String = "") async {
        guard let v = VehicleChoice.selected(vehicles, chosen: chosen) else { return }
        if let vehicleID, vehicleID != v.id {
            // Another truck: nothing read from the one before may stand in for it.
            liveSoc = nil
            packKwh = nil
            truckStart = nil
            sending.clear()
        }
        vehicleID = v.id
        vehicleName = v.name
        vehicleModel = v.model
        vehicleYear = v.modelYear
        if let s = try? await source.vehicleState(id: v.id), vehicleID == v.id {
            liveSoc = s.batteryLevelPct
            packKwh = s.batteryCapacityKwh.flatMap { $0 > 0 ? $0 : nil }
        }
        let start = await Self.start(source: source, id: v.id)
        if vehicleID == v.id { truckStart = start }
    }

    /// Where a plan from the truck starts: the server's answer (a recent fix, or an old one the truck has not driven away from since). A
    /// server from before that route (404) is asked the truck's state instead, as before.
    private static func start(source: some TripSource, id: String) async -> PlanStart.Position? {
        do {
            return try await source.planStart(id: id).position
        } catch APIError.server(status: 404, _, _) {
            guard let c = (try? await source.truckPosition(id: id))?.coordinate else { return nil }
            return PlanStart.Position(lat: c.latitude, lon: c.longitude)
        } catch {
            return nil
        }
    }

    /// Type-ahead, as the web's LocationSearch: at least 2 characters, a short pause after the last keystroke, up to 8 matches, and the
    /// request of an earlier keystroke dropped (cancel the task; a newer search also wins over a late answer). Run it from `.task(id: query)`
    /// so the next keystroke cancels this one.
    func typeAhead(source: some TripSource, query: String, debounce: Duration = TripPlanLogic.typeAheadDebounce) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= TripPlanLogic.typeAheadMinChars else {
            searchGeneration += 1
            searching = false
            clearSearch()
            return
        }
        searching = true
        try? await Task.sleep(for: debounce)
        if Task.isCancelled { return }
        await fetch(source: source, q: q)
    }

    /// The keyboard's Search key: the same search at once, without the pause.
    func search(source: some TripSource, query: String) async {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= TripPlanLogic.typeAheadMinChars else { return }
        await fetch(source: source, q: q)
    }

    private func fetch(source: some TripSource, q: String) async {
        searchGeneration += 1
        let mine = searchGeneration
        searching = true
        searchMessage = nil
        do {
            var near: (latitude: Double, longitude: Double)?
            if let origin { near = (origin.latitude, origin.longitude) } else {
                if truckNear == nil, let s = truckStart { truckNear = (s.lat, s.lon) }
                near = truckNear
            }
            let found = try await source.geocode(q, count: TripPlanLogic.typeAheadCount, near: near)
            guard mine == searchGeneration, !Task.isCancelled else { return }
            results = found
            if found.isEmpty { searchMessage = "No match for that. Try a city, or a street and a city." }
        } catch {
            guard mine == searchGeneration, !Task.isCancelled else { return }
            results = []
            searchMessage = TripPlanLogic.searchFailure(error)
        }
        searching = false
    }

    func clearSearch() {
        searchGeneration += 1
        searching = false
        results = []
        searchMessage = nil
    }

    var canPlan: Bool { destination != nil && state != .planning }

    func plan(source: some TripSource) async {
        await plan(source: source, stops: nil)
    }

    /// `stops`: the places to pass through; nil: those of the trip on screen, when it goes to the same place.
    /// `without`: those the person asked to leave out.
    /// `oneDay`: without its nights, which otherwise stay as its stops do.
    private func plan(source: some TripSource, stops: [PlanVia]?, without: [PlanVia] = [], oneDay: Bool = false) async {
        guard let destination, work != .planning else { return }
        turn += 1
        let asked = turn
        // The day and time shown at the tap are the ones planned, whatever the form does meanwhile.
        let tapped = leaveNow ? nil : departure
        let from = startID
        var next = TripInputs(origin: origin, destination: destination, soc: useTruckCharge ? nil : startingSoc, target: arrivalTarget, departure: tapped,
                              takenOut: shown.inputs?.takenOut ?? [], kept: shown.inputs?.kept ?? [:])
        if let stops {
            next.vias = stops
            next.takenOut.formUnion(without.compactMap(\.key))
            if let before = shown.inputs, before.end == next.end { next.nights = before.nights }
        } else if let before = shown.inputs, before.end == next.end {
            next.vias = before.vias
            if !oneDay { next.nights = before.nights }
            next.customOrder = before.customOrder
        }
        shown.inputs = next
        shown.answer = nil
        sending.clear()
        work = .planning
        nightStep = .none
        focusedStop = nil
        roadLine = []
        along = .off
        updateProblem = nil
        let start: TripInputs.Point
        if let origin = next.origin {
            start = .init(lat: origin.latitude, lon: origin.longitude)
        } else {
            if let id = vehicleID {
                let start = await Self.start(source: source, id: id)
                if vehicleID == id { truckStart = start }
            }
            guard asked == turn else { return }
            guard let s = truckStart else {
                work = .failed("The truck hasn't reported where it is. Pick a starting place.")
                return
            }
            start = .init(lat: s.lat, lon: s.lon)
        }
        next.start = start
        next.truck = vehicleID
        if let tapped {
            let found = await zone(at: (start.lat, start.lon), source: source)
            guard asked == turn else { return }
            let zone = found ?? (zoneFor == from ? tapped.zone : nil)
            let leave = tapped.on(zone)
            if startID == from, departure == tapped { departure = leave; zoneFor = from }
            next.departure = leave
        }
        next.leaving = next.departure?.at ?? Date()
        shown.inputs = next
        do {
            let answer = try await ask(next, from: start, source: source)
            guard asked == turn else { return }
            guard let answer else { work = .failed("The planner found no route for that trip."); return }
            learnZone(answer.days?.days.first?.startTz ?? answer.plan.startTz, at: (start.lat, start.lon), from: from, tapped: tapped)
            shown.answer = answer
            work = .idle
        } catch {
            guard asked == turn else { return }
            if Task.isCancelled { work = .idle; return }
            work = .failed(TripPlanLogic.failure(error, singleDay: next.nights.isEmpty))
        }
    }

    /// The planner's answer for `trip` as it is, by days when it has nights; nil when it found no route.
    private func ask(_ trip: TripInputs, from start: TripInputs.Point, source: some TripSource) async throws -> ShownTrip.Answer? {
        if trip.nights.isEmpty {
            let body = TripPlanLogic.request(
                vehicleID: vehicleID, origin: (start.lat, start.lon), destination: (trip.end.lat, trip.end.lon),
                startingSoc: trip.soc, departAt: trip.departure?.at, departLocal: trip.departure?.local, packKwh: packKwh, target: trip.target, vias: trip.vias,
                settings: .init(trip.kept))
            let plan = try await TripPlanLogic.retryOnceAfterReconnect { try await source.planTrip(body) }
            return plan.best == nil ? nil : .init(plan: plan)
        }
        let body = daysRequest(trip, from: start)
        let days = try await TripPlanLogic.retryOnceAfterReconnect { try await source.planMultiday(body) }
        guard let first = days.days.first?.plan, first.best != nil else { return nil }
        return .init(plan: first, days: days, planIsFirstDay: true)
    }

    private func daysRequest(_ trip: TripInputs, from start: TripInputs.Point) -> TripMultidayRequest {
        TripPlanLogic.multidayRequest(
            vehicleID: vehicleID, startingSoc: trip.soc, packKwh: packKwh, startAt: trip.leaving, startLocal: trip.departure?.local,
            origin: (start.lat, start.lon), destination: (trip.end.lat, trip.end.lon), nights: trip.nights, vias: trip.vias, target: trip.target, kept: trip.kept)
    }

    /// Plans the trip without its nights, after it couldn't be planned with them.
    func planInOneDay(source: some TripSource) async {
        await plan(source: source, stops: nil, oneDay: true)
    }

    /// Plans the trip with none of its stops, after it couldn't be planned with them.
    func planWithoutStops(source: some TripSource) async {
        await plan(source: source, stops: [], without: vias)
    }

    /// The daily limit changed: a list of stays found for the old one no longer fits. The nights of a saved trip stay.
    func drivingLimitChanged() {
        guard nightStep != .looking, shown.answer?.planIsFirstDay != true else { return }
        nightStep = .none
        dropNight()
    }

    /// Looks for stays near where a day's driving runs out, for the person to choose from.
    func findNight(source: some TripSource) async {
        guard let route = plan?.best, night == .none || isFailedNight else { return }
        nightStep = .looking
        let asked = turn
        do {
            let found = try await source.overnightCandidates(TripPlanLogic.overnightRequest(route, roadLine: roadLine))
            guard asked == turn else { return }
            if found.target?.reachesEnd == true {
                nightStep = .failed("This trip fits in one day.")
            } else if found.candidates.isEmpty, !found.fallbackStays.isEmpty {
                var shown = found
                shown.fallbackStays = Array(found.fallbackStays.prefix(5))
                nightStep = .chooseFallback(shown)
            } else if found.candidates.isEmpty {
                nightStep = .failed(TripPlanLogic.noStaysMessage(found, driveSec: route.totalDriveDurationSec, metric: NowFormat.usesMetric))
            } else {
                nightStep = .choose(Array(found.candidates.prefix(5)))
            }
        } catch {
            guard asked == turn else { return }
            if Task.isCancelled { nightStep = .none; return }
            nightStep = .failed(TripPlanLogic.failure(error))
        }
    }

    /// Plans two days with the night at `stay`.
    func planNight(source: some TripSource, at stay: OvernightCandidates.Candidate, morning: OvernightCandidates.FastCharger? = nil) async {
        guard var next = shown.inputs, let start = next.start, plan != nil, !busy, !planned2Days else { return }
        nightStep = .planning
        let asked = turn, before = next.departure
        // As the one-day plan: a trip planned again from now does not go back to the departure that passed.
        let leave = before.flatMap { $0.at == next.leaving ? $0 : nil }
        next.departure = leave
        if next.origin != nil { next.truck = vehicleID }
        next.nights = [PlannedNight(stay: stay, morning: morning)]
        let body = daysRequest(next, from: start)
        do {
            let result = try await TripPlanLogic.retryOnceAfterReconnect { try await source.planMultiday(body) }
            guard asked == turn else { return }
            focusedStop = nil
            guard !result.days.isEmpty else { nightStep = .failed("The planner found no route for that trip."); return }
            shown.inputs = next
            shown.answer?.days = result
            shown.answer?.asSaved = false
            leaveNowIfPassed(before)
            readOnStartClock()
            nightStep = .none
        } catch {
            guard asked == turn else { return }
            if Task.isCancelled { nightStep = .none; return }
            nightStep = .failed(TripPlanLogic.failure(error))
        }
    }

    /// Back to one day. The pins are numbered differently on the one route than on the two days, so a picked pin is let go either way.
    /// A saved trip opened with its nights has no plan of the whole way in one day yet, so one is asked for; until it is in, the days stay.
    func clearNight(source: some TripSource) async {
        focusedStop = nil
        if shown.answer?.planIsFirstDay == true {
            await replan(adding: vias, asked: .oneDay, source: source)
            return
        }
        nightStep = .none
        dropNight()
    }

    private func dropNight() {
        guard shown.answer?.days != nil else { return }
        shown.answer?.days = nil
        shown.inputs?.nights = []
        shown.answer?.asSaved = false
    }

    /// Shows a saved trip as it was saved, with no planner call. The form takes its inputs, so planning again starts from them. `saved` is the
    /// trip an update writes to; nil: a sample, which is not the person's.
    func open(_ r: SavedTripLogic.Restored, saved: SavedTrip? = nil) {
        turn += 1
        cancelMove()
        closeCallout()
        updateProblem = nil
        sending.clear()
        if plan?.raw != r.plan.raw { roadLine = []; along = .off } // the map does not report the same line twice
        let ahead = r.departure.flatMap { $0.at > Date() ? $0 : nil }
        shown = ShownTrip(
            saved: saved,
            savedKeys: r.vias.map(\.key),
            inputs: TripInputs(origin: r.origin, start: .init(lat: r.origin.latitude, lon: r.origin.longitude), destination: r.destination, soc: r.startingSoc,
                               target: r.target ?? TripPlanLogic.arrivalTargetPercent, departure: ahead, leaving: ahead?.at ?? Date(),
                               vias: r.vias, nights: r.nights, customOrder: !r.vias.isEmpty, kept: r.inputs),
            answer: .init(plan: r.plan, days: r.multiday, planIsFirstDay: r.multiday != nil, asSaved: true))
        work = .idle
        nightStep = .none
        focusedStop = nil
        origin = r.origin
        destination = r.destination
        useTruckCharge = r.startingSoc == nil
        if let soc = r.startingSoc { startingSoc = soc }
        arrivalTarget = plannedTarget
        openDeparture(ahead, at: r.origin)
    }

    /// The server has `sent` as `trip` now. When another is on screen, nothing changes there. The stops may have been changed since it was sent.
    func saved(_ trip: SavedTrip, for sent: ShownTrip) {
        guard shown.id == sent.id else { return }
        shown.saved = trip
        shown.savedKeys = SavedTripLogic.keys(of: trip, sent: sent.inputs?.vias ?? [])
    }

    /// The saved trip `id` was deleted: what is on screen stays, as one that isn't saved, and no late answer makes it a saved one again.
    func deletedSaved(_ id: String) {
        guard shown.saved?.id == id else { return }
        shown.saved = nil
        shown.id = UUID()
    }

    func savedInputs() -> JSONValue? { shown.savedInputs }
    func savedPlan() -> JSONValue? { shown.savedPlan }

    var planned2Days: Bool { if case .planned = night { return true } else { return false } }

    /// "Seattle to Spokane", for a name field.
    var suggestedName: String? {
        shownDestination.map { SavedTripLogic.suggestedName(origin: shownOrigin?.line, destination: $0.line) }
    }

    private var isFailedNight: Bool { if case .failed = nightStep { return true } else { return false } }
}


/// The layer search as the settings shape it, apart from the model so a test can read what is sent.
enum LayerSearch {
    /// Whether the line searched starts at the trip's own origin, the only place the "hide chargers near the start" setting applies (the person starts charged
    /// there). False for Day 2 and later (they start at an overnight stop) and for a re-plan from the truck's position partway through a trip (the web has
    /// one: you are not leaving charged). The iPhone has no re-plan from the truck's position today; whoever adds one must pass `replanFromTruck: true`.
    static func startsAtOrigin(day: Int?, replanFromTruck: Bool = false) -> Bool {
        !replanFromTruck && (day == nil || day == 1)
    }

    /// The request for `kinds` along `path`. With the person's settings it carries the three that shape the search; `startsAtOrigin` is false for a line that
    /// starts somewhere other than the trip's origin (Day 2 and later start at an overnight stop), and then nothing near its start is hidden.
    static func request(path: [[Double]], kinds: [String], settings: PlannerMapSettings?, startsAtOrigin: Bool) -> CorridorLayersRequest {
        guard let settings else { return CorridorLayersRequest(path: path, kinds: kinds, limit: nil) }
        return CorridorLayersRequest(path: path, kinds: kinds, limit: nil, preset: settings.corridor,
                                     startExcludeMi: startsAtOrigin ? settings.startExcludeMi : 0, minFastKw: settings.minFastKw)
    }
}

protocol PlannerPrefsSource: Sendable {
    func plannerPrefs() async throws -> PlannerPrefs
}

extension APIClient: PlannerPrefsSource {}
