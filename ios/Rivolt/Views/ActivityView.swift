import SwiftUI

/// The Activity tab: one month of the selected truck's drives and charges on a timeline, newest first and grouped by day,
/// with the month stepper and an All / Drives / Charges / Trips filter, as the web's feed; or (List / Map / Efficiency) the
/// month's routes and charges on our own map, or its efficiency breakdowns, as the web's Activity views. Read-only. A
/// row, a route or a dot opens its detail.
struct ActivityView: View {
    @Environment(AppState.self) private var state
    @AppStorage("rivolt.selected_vehicle") private var selectedID = ""
    @State private var vehicles: [Vehicle] = []
    @State private var model = ActivityModel()
    @State private var roadTrips = RoadTripsModel()
    @State private var monthLoadedOnce = false
    /// A pull in the list while the map or the efficiency view was not on screen: the next time one opens it reads again, not from what it held.
    @State private var staleViews: Set<ActivityMode> = []
    /// The scope Now, Activity and Truck share (see `PeriodControl`).
    /// The saved choice, else the last 30 days on a first visit (see `AppState.activityPeriod`).
    private var month: Period { state.activityPeriod }
    @State private var filter = ActivityFilter.all
    /// List every launch (not kept): the accessible view first, and no map read on a slow connection unless asked.
    @State private var mode = ActivityMode.list
    @State private var picked: ActivityItem?
    /// Why a tapped charge notification opened nothing.
    @State private var notifiedProblem: String?
    @State private var makingTrip = false
    /// The road trip whose page is open.
    @State private var openTrip: String?
    /// The trip just made, until the screen that made it has closed; then it opens.
    @State private var madeTrip: String?
    private let calendar = Calendar.current

    private var vehicleID: String? {
        VehicleChoice.id(vehicles, chosen: selectedID)
    }

    private var days: [ActivityDay] {
        guard let r = model.response else { return [] }
        let days = ActivityLogic.days(r, filter: filter, calendar: calendar)
        guard showsRoadTrips, filter == .all, let trips = shownTrips?.trips else { return days }
        return ActivityLogic.days(days, roadTrips: trips, until: month.end, calendar: calendar)
    }

    private var onlyTrips: Bool { showsRoadTrips && filter == .trips }
    /// The trips of the period on screen; nil until they are read, not those of the period before.
    private var tripsAreRead: Bool { roadTrips.isAbout(vehicleID: vehicleID, period: month) }
    private var shownTrips: RoadTripList? { tripsAreRead ? roadTrips.list : nil }
    /// Road trips are a list only; `mode` stays as it was, so leaving them brings the earlier view back.
    private var shownMode: ActivityMode { onlyTrips ? .list : mode }

    var body: some View {
        NavigationStack {
            Group {
                switch shownMode {
                case .list: listBody
                case .map: mapBody
                case .efficiency: efficiencyBody
                }
            }
            .background(ThemePageBackground().ignoresSafeArea())
            .overlay {
                if shownMode == .list && !onlyTrips && model.isLoading && model.response == nil { ProgressView().controlSize(.large) }
            }
            .toolbar(.hidden, for: .navigationBar)
            .themeTitleBar {
                VStack(spacing: 0) {
                    // The demo menu's Refresh reads whichever view is open again.
                    ThemeTopBar {
                        AccountMenu(vehicleID: vehicleID, onRefresh: {
                            Task { await load(force: true); await loadRoadTrips(force: true); await loadMap(force: true); await loadEfficiency(force: true) }
                        })
                    }
                    titleRow
                }
            }
            .alert(notifiedProblem ?? "", isPresented: Binding(get: { notifiedProblem != nil }, set: { if !$0 { notifiedProblem = nil } })) {
                Button("OK", role: .cancel) {}
            }
            // A tap on the map opens the drive or charge, as a row does.
            .navigationDestination(item: $picked) { ActivityDetailView(item: $0, calendar: calendar) }
            .navigationDestination(item: $openTrip) { WholeTripView(id: $0, vehicles: vehicles, calendar: calendar, onChanged: roadTripsChanged) }
            .sheet(isPresented: $makingTrip, onDismiss: { if let made = madeTrip { (openTrip, madeTrip) = (made, nil) } }) {
                if let vehicleID {
                    TripPickerView(trip: nil, vehicleID: vehicleID, earliest: state.historyStart, calendar: calendar) { madeTrip = $0; roadTripsChanged() }
                        .followsAppearance()
                }
            }
            .task(id: "\(vehicleID ?? "")|\(month.key)") {
                // Paging through months quickly reads only the one the person stops on: each read spends the server's per-minute allowance.
                if monthLoadedOnce {
                    try? await Task.sleep(for: .milliseconds(350))
                    if Task.isCancelled { return }
                }
                monthLoadedOnce = true
                await load(force: false)
            }
            .task(id: "\(showsRoadTrips)|\(vehicleID ?? "")|\(month.key)") {
                if monthLoadedOnce { try? await Task.sleep(for: .milliseconds(350)); if Task.isCancelled { return } }
                await loadRoadTrips()
            }
            .task(id: "\(shownMode.rawValue)|\(vehicleID ?? "")|\(month.key)") {
                if monthLoadedOnce { try? await Task.sleep(for: .milliseconds(350)); if Task.isCancelled { return } }
                // Coming back to a view after a pull in the list reads it again (the map has no pull of its own: a map pans).
                let reread = staleViews.remove(mode) != nil
                await loadMap(force: reread)
                await loadEfficiency(force: reread)
            }
            .task { if vehicles.isEmpty { vehicles = (try? await state.client.vehicles()) ?? [] } }
            // A price set on a charge's page: the list (its charge and drive costs) is read again, the map's and efficiency's too when open.
            .task(id: state.pricingRevision) {
                guard state.pricingRevision > 0 else { return }
                await load(force: true)
                await loadRoadTrips(force: true)
                await loadMap(force: true)
            }
            // A tapped charging-done notification: open that charge's page once the month is loaded.
            .task(id: "\(state.notifications.pendingRoute.map { "\($0)" } ?? "")|\(model.response?.charges.count ?? -1)") { openNotifiedCharge() }
            // App Store screenshots only: open the first drive or charge of the month once the list is there.
            .task(id: days.count) {
                guard let kind = StoreShots.open, picked == nil, !days.isEmpty else { return }
                // The biggest one of the month: the longest drive, or the charge that added the most energy.
                let items = days.flatMap(\.items)
                switch kind {
                case "drive":
                    picked = items.compactMap { item -> (ActivityItem, Double)? in if case .drive(let d) = item { return (item, d.distanceMi) }; return nil }
                        .max { $0.1 < $1.1 }?.0
                default:
                    // One with a price, so the page shows what it cost; Rivian billed first (StoreShots.charge).
                    let charges = items.compactMap { item -> (ActivityItem, ActivityCharge)? in if case .charge(let c) = item { return (item, c) }; return nil }
                    let pick = StoreShots.charge(charges.map(\.1))
                    picked = charges.first { $0.1.id == pick?.id }?.0
                }
            }
            // App Store screenshots only: the demo server limits heavy reads a minute, so if the first read lost out, read again once it has refilled.
            .task {
                guard StoreShots.open != nil else { return }
                try? await Task.sleep(nanoseconds: 65_000_000_000)
                if days.isEmpty { await load(force: true) }
            }
        }
    }

    private func openNotifiedCharge() {
        guard case .charge(let id)? = state.notifications.pendingRoute, model.response != nil else { return }
        state.notifications.pendingRoute = nil
        mode = .list
        if filter == .trips { filter = .all }
        Task {
            if let c = await model.charge(id, reread: { await load(force: true) }) { picked = .charge(c) }
            else { notifiedProblem = model.failed ? "Couldn't load that charge. Pull down to try again." : "That charge isn't in the list on screen. Check the truck and dates above." }
        }
    }

    private var controls: some View { ActivityControls(mode: $mode, filter: $filter, roadTrips: showsRoadTrips) }

    private var listBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                controls
                if onlyTrips {
                    RoadTripsList(list: shownTrips, failed: tripsAreRead && roadTrips.failed, cut: roadTrips.cut, when: month.inPhrase(calendar: calendar), calendar: calendar,
                                  onOpen: { openTrip = $0 }, onNew: state.ownTripsOn && vehicleID != nil ? { makingTrip = true } : nil) { Task { await loadRoadTrips(force: true) } }
                } else {
                    status
                }
                let shownDays = onlyTrips ? [] : days
                if !shownDays.isEmpty {
                    ActivityDayList(days: shownDays, currency: roadTrips.list?.currency ?? "USD", calendar: calendar) { openTrip = $0 }
                }
            }
            .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 4 * Theme.unit)
        }
        // The map has no pull of its own (a map pans): a pull in the list marks it, and the efficiency view, to be read again when opened.
        .pullToRefresh { staleViews = [.map, .efficiency]; await load(force: true); await loadRoadTrips(force: true) }
    }

    /// The month's efficiency breakdowns (the web's Activity "Efficiency").
    private var efficiencyBody: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                controls
                EfficiencyView(shown: state.efficiency.shown, monthName: month.spokenTitle(calendar: calendar))
            }
            .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 4 * Theme.unit)
        }
        .pullToRefresh { await loadEfficiency(force: true) }
    }

    /// The month on the map: the screen's main content, pannable and zoomable.
    private var mapBody: some View {
        let map = state.activityMap
        let shown = (filter != .charges && !map.drives.isEmpty) || (filter != .drives && !map.charges.isEmpty)
        return VStack(alignment: .leading, spacing: 16) {
            controls
            if map.failed {
                Text("Couldn't load the map. Switch to List and back to try again.").themeText(.subline, color: Theme.estimate)
            } else if shown {
                ActivityMapView(drives: map.drives, charges: map.charges, filter: filter) { pick in
                    if let r = model.response { picked = ActivityLogic.item(for: pick, in: r) }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if map.isLoading || map.key == nil {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                Text(emptyText).themeText(.subline)
            }
            if !shown { Spacer(minLength: 0) }
        }
        .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 4 * Theme.unit)
    }

    @ViewBuilder
    private var status: some View {
        if model.limited {
            Text("Rivolt is busy right now. Try again in a moment.").themeText(.subline, color: Theme.estimate)
        } else if model.failed && model.response == nil {
            Text(model.problem ?? "Couldn't load this period. Pull to try again.").themeText(.subline, color: Theme.estimate)
        } else if model.response != nil && days.isEmpty {
            Text(emptyText).themeText(.subline)
        }
    }

    private var emptyText: String {
        let m = month.inPhrase(calendar: calendar)
        switch filter {
        case .all: return "No drives or charges \(m)."
        case .drives: return "No drives \(m)."
        case .charges: return "No charges \(m)."
        case .trips: return "No trips \(m)."
        }
    }

    private var titleRow: some View {
        VStack(spacing: 0) {
            ThemeTitleRow(title: "Activity") {
                PeriodControl(activity: true)
            }
            VehicleScopeNote(vehicles: vehicles).padding(.horizontal, 4 * Theme.unit)
        }
    }

    /// The map's lists, read only when the Map view is open (the web's Activity map lists).
    private func loadMap(force: Bool = false) async {
        guard shownMode == .map else { return }
        if vehicles.isEmpty { vehicles = (try? await state.client.vehicles()) ?? [] }
        guard let id = vehicleID else { return }
        await state.activityMap.load(source: state.client, vehicleID: id, month: month, force: force, calendar: calendar)
    }

    /// Efficiency for the month, read only when that view is open.
    private func loadEfficiency(force: Bool = false) async {
        guard shownMode == .efficiency else { return }
        if vehicles.isEmpty { vehicles = (try? await state.client.vehicles()) ?? [] }
        guard let id = vehicleID else { return }
        await state.efficiency.load(source: state.client, vehicleID: id, month: month, metric: NowFormat.usesMetric, force: force, calendar: calendar)
    }

    private var showsRoadTrips: Bool { state.designPreview.contains("whole_trip") }

    private func roadTripsChanged() { Task { await loadRoadTrips(force: true) } }

    private func loadRoadTrips(force: Bool = false) async {
        guard showsRoadTrips else { return }
        if vehicles.isEmpty {
            do { vehicles = try await state.client.vehicles() } catch { return roadTrips.noVehicle(period: month, error: error) }
        }
        guard let id = vehicleID else { return roadTrips.noVehicle(period: month) }
        await roadTrips.load(source: state.client, vehicleID: id, period: month, force: force, calendar: calendar)
    }

    private func load(force: Bool) async {
        if vehicles.isEmpty { vehicles = (try? await state.client.vehicles()) ?? [] }
        guard let id = vehicleID else { return }
        await model.load(source: state.client, vehicleID: id, month: month, force: force, calendar: calendar)
    }
}

/// The filter (All, Drives, Charges, Trips), and the view (List, Map, Efficiency) on a row of its own under it, as on the web.
/// Trips are a list only: no view row. Efficiency is drives only: it shows Drives, and another choice leaves it for that list. The filter
/// itself is left alone, so the choice made before is back in List and Map.
struct ActivityControls: View {
    @Binding var mode: ActivityMode
    @Binding var filter: ActivityFilter
    /// Road trips are switched on for this account.
    var roadTrips = false
    /// ImageRenderer can't draw a system Menu (it paints a placeholder), so the snapshot test shows the button the menu opens from.
    var drawsMenuAsButton = false
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            ThemeSegmented(options: ActivityFilter.choices(roadTrips: roadTrips).map { ThemeSegmented<ActivityFilter>.Option(id: $0, label: $0.label) }, selection: choice)
            if typeSize.isAccessibilitySize, !onlyTrips {
                viewMenu
            } else if !onlyTrips {
                ThemeSegmented(options: ActivityMode.allCases.map { ThemeSegmented<ActivityMode>.Option(id: $0, label: $0.label) }, selection: $mode,
                               accessibilityName: "View", fillsWidth: true)
            }
        }
    }

    private var onlyTrips: Bool { roadTrips && filter == .trips }

    private var choice: Binding<ActivityFilter> {
        Binding(get: { mode == .efficiency && !onlyTrips ? .drives : filter },
                set: { picked in
                    if mode == .efficiency {
                        if picked == .drives, !onlyTrips { return }
                        mode = .list
                    }
                    filter = picked
                })
    }

    /// At accessibility text sizes the three views would stack as three full-width rows and push every item below the fold
    /// (the scroll audit), so the view control is one button that opens a menu: "View: List".
    @ViewBuilder
    private var viewMenu: some View {
        if drawsMenuAsButton {
            viewMenuLabel
        } else {
            Menu {
                Picker("View", selection: $mode) {
                    ForEach(ActivityMode.allCases) { Text($0.label).tag($0) }
                }
            } label: {
                viewMenuLabel
            }
            .accessibilityLabel("View, \(mode.label)")
            .accessibilityHint("Choose List, Map or Efficiency")
        }
    }

    private var viewMenuLabel: some View {
            HStack(spacing: 2 * Theme.unit) {
                Text("View: \(mode.label)")
                    .font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body))
                    .foregroundStyle(Theme.textPrimary)
                AppIconView(.pickerMenu, size: 16, relativeTo: .footnote).foregroundStyle(Theme.textSecondary)
            }
            .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 2 * Theme.unit)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card.opacity(0.5), in: RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
            .contentShape(Rectangle())
    }
}

/// The list's days and their rows. Lazy: "All time" is up to thousands of rows, and building them all froze the screen for seconds.
struct ActivityDayList: View {
    let days: [ActivityDay]
    let currency: String
    let calendar: Calendar
    let openTrip: (String) -> Void

    var body: some View {
        LazyVStack(alignment: .leading, spacing: 16) {
            ForEach(days) { day in
                VStack(alignment: .leading, spacing: 12) {
                    ActivityDayHeader(day: day.day, calendar: calendar)
                    VStack(spacing: 0) {
                        ForEach(day.trips) { t in
                            FeedRail(color: Theme.accentFill) { RoadTripRow(trip: t, currency: currency, calendar: calendar) { openTrip(t.tripId) } }
                        }
                        ForEach(day.items) { item in
                            NavigationLink {
                                ActivityDetailView(item: item, calendar: calendar)
                            } label: {
                                ActivityFeedRow(item: item, calendar: calendar)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
        }
    }
}
