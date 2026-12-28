import SwiftUI

/// One road trip, there and back: the map, the totals, what stood out, each day with the saved plan that covers it, and the charging trouble
/// (design key whole_trip), as the web's page. The person can give it a name; everything else on it is read only.
struct WholeTripView: View {
    let id: String
    var calendar: Calendar = .current
    var onRenamed: () -> Void = {}

    @Environment(\.dismiss) private var dismiss
    @Environment(AppState.self) private var state
    @State private var model = WholeTripModel()
    @State private var naming = false
    @State private var sharing = false
    @State private var vehicles: [Vehicle] = []
    /// The price revision the page was read at: a price set on one of its charges reads it again, coming back from a drive does not.
    @State private var readAt: Int?

    private var title: String {
        guard let t = model.trip else { return "Road trip" }
        return t.trip.shownName ?? WholeTripLogic.dates(t.trip, calendar: calendar)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                switch model.phase {
                case .loading:
                    ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(.top, 80)
                case .failed(let why):
                    failed(why)
                case .loaded(let t):
                    WholeTripContent(trip: t, model: model, calendar: calendar)
                }
            }
            .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 4 * Theme.unit)
        }
        .background(ThemePageBackground().ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .safeAreaInset(edge: .top, spacing: 0) { header }
        .task(id: state.pricingRevision) {
            let revision = state.pricingRevision
            guard readAt != revision || model.trip == nil else { return }
            await model.load(source: state.client, id: id, calendar: calendar)
            if !Task.isCancelled { readAt = revision }
        }
        .sheet(isPresented: $naming) {
            if let t = model.trip {
                TripNameSheet(name: t.trip.shownName ?? "", dates: WholeTripLogic.dates(t.trip, calendar: calendar)) { name in
                    try await model.rename(source: state.client, to: name)
                    onRenamed()
                }
                .followsAppearance()
            }
        }
        .sheet(isPresented: $sharing) {
            if let t = model.trip {
                TripCardSheet(trip: t, vehicleModel: vehicles.first { $0.id == t.trip.vehicleId }?.model ?? "",
                              cost: WholeTripLogic.cost(t, charges: model.charges), calendar: calendar, userID: state.lastMe?.userId)
                    .followsAppearance()
            }
        }
        // The truck's model for the shared image; without it the image names none.
        .task { if !state.isDemo, vehicles.isEmpty { vehicles = (try? await state.client.vehicles()) ?? [] } }
    }

    @ViewBuilder
    private func failed(_ why: WholeTripModel.Failure) -> some View {
        switch why {
        case .limit(let limit):
            ProLimitNote(limit: limit)
        case .missing:
            Text("This trip can't be found").themeText(.value, color: Theme.textPrimary)
            Text("Its drives may have been merged, edited or deleted.").themeText(.subline)
        case .other:
            Text("Couldn't load this trip. Try again in a moment.").themeText(.value, color: Theme.estimate)
            Button("Try again") { Task { await model.load(source: state.client, id: id, calendar: calendar) } }.buttonStyle(ThemeSecondaryButtonStyle())
        }
    }

    private var header: some View {
        VStack(spacing: 0) {
            ThemeTopBar { AccountMenu(vehicleID: nil, onRefresh: nil) }
            // One row when the title and the actions fit on it; a long name takes its own lines above them.
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .center, spacing: 16) {
                    heading.fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 8)
                    actions
                }
                VStack(alignment: .leading, spacing: 2 * Theme.unit) {
                    heading.lineLimit(3).frame(maxWidth: .infinity, alignment: .leading)
                    HStack(spacing: 16) { actions }.frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 2 * Theme.unit)
            .background(Theme.background)
            .overlay(alignment: .bottom) { Rectangle().fill(Theme.border).frame(height: 1) }
        }
    }

    private var heading: some View {
        Text(title).themeText(.hero).accessibilityAddTraits(.isHeader).accessibilityIdentifier("trip-title")
    }

    @ViewBuilder private var actions: some View {
        if model.trip != nil && !state.isDemo {
            action("Rename") { naming = true }.accessibilityIdentifier("trip-rename")
            action("Share") { sharing = true }.accessibilityIdentifier("trip-share")
        }
        Button { dismiss() } label: {
            Label("all activity", systemImage: "arrow.left").font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body))
                .padding(.vertical, 13).contentShape(Rectangle())
        }
        .padding(.vertical, -13)
        .foregroundStyle(Theme.textBody)
        .accessibilityIdentifier("trip-back")
    }

    /// A header action: a finger's height to tap, the header keeps its own.
    private func action(_ label: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            Text(label).font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body)).padding(.vertical, 13).contentShape(Rectangle())
        }
        .padding(.vertical, -13)
        .foregroundStyle(Theme.textBody)
    }
}

/// The loaded page.
private struct WholeTripContent: View {
    let trip: WholeTrip
    let model: WholeTripModel
    let calendar: Calendar

    var body: some View {
        let metric = NowFormat.usesMetric
        let cost = WholeTripLogic.cost(trip, charges: model.charges)
        VStack(alignment: .leading, spacing: 4) {
            Text(WholeTripLogic.subtitle(trip, calendar: calendar)).themeText(.subline).accessibilityIdentifier("trip-subtitle")
            if trip.inProgress { Text("Still on the way. The figures are so far.").themeText(.subline) }
            if model.rowsFailed {
                Text("Some drives or charges couldn't be loaded, so the lists are incomplete. The cost may leave out a charge with no price.").themeText(.subline, color: Theme.estimate)
            }
            if model.mapFailed { Text("The map couldn't be loaded. The totals are not affected.").themeText(.subline, color: Theme.estimate) }
        }
        .fixedSize(horizontal: false, vertical: true)
        WholeTripMap(routes: model.routes, stops: model.stops, failed: model.mapFailed)
        PairGrid(items: WholeTripLogic.totals(trip, cost: cost, metric: metric)) { KpiTileView(tile: $0) }
            .accessibilityElement(children: .contain).accessibilityIdentifier("trip-totals")
        insights(metric: metric)
        if trip.days.contains(where: { $0.planStatus == "pro" }) { ProLimitNote(limit: .proRequired, message: ProCopy.planVsActualLimit) }
        ForEach(trip.days) { WholeTripDayCard(day: $0, trip: trip, drives: model.drives, charges: model.charges, calendar: calendar) }
        trouble
    }

    @ViewBuilder
    private func insights(metric: Bool) -> some View {
        if !trip.insights.isEmpty {
            ThemeSection(title: "What stood out") {
                ForEach(Array(trip.insights.enumerated()), id: \.offset) { _, i in
                    VStack(alignment: .leading, spacing: 4) {
                        (Text(i.date.map { "\(WholeTripLogic.dayLabel($0)): " } ?? "").foregroundColor(Theme.textTertiary)
                            + Text(WholeTripLogic.text(i, metric: metric)).foregroundColor(Theme.textBody))
                            .font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body))
                            .fixedSize(horizontal: false, vertical: true)
                        if i.code == "unpriced" { priceLinks(i.chargeIds ?? []) }
                    }
                }
            }
            .accessibilityElement(children: .contain).accessibilityIdentifier("trip-insights")
        }
    }

    @Environment(AppState.self) private var state

    /// Each charge with no price opens its own page, where the price is set.
    @ViewBuilder
    private func priceLinks(_ ids: [String]) -> some View {
        let found = ids.compactMap { model.charges?[$0] }
        if !state.isDemo && !found.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(found.enumerated()), id: \.element.id) { n, c in
                    NavigationLink(found.count == 1 ? "Add its price" : "Add price \(n + 1)") {
                        ActivityDetailView(item: .charge(c), calendar: calendar, backTitle: "road trip")
                    }
                    .font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body)).tint(Theme.accent)
                }
            }
        }
    }

    @ViewBuilder
    private var trouble: some View {
        if !trip.trouble.isEmpty {
            ThemeSection(title: "Charging trouble") {
                ForEach(Array(trip.trouble.enumerated()), id: \.offset) { i, x in
                    if i > 0 { Divider().overlay(Theme.border) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(WholeTripLogic.dayLabel(x.date)), \(ActivityLogic.timeOfDay(x.startedAt, calendar: calendar))\(x.network.isEmpty ? "" : " · \(x.network)")").themeText(.subline)
                        Text(WholeTripLogic.title(x)).themeText(.value, color: Theme.textPrimary)
                        ForEach(x.reasons, id: \.state) { r in
                            Text("• \(r.text)\(r.count > 1 ? " (\(r.count) times)" : "")").themeText(.subline)
                        }
                        worked(x.worked)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                }
            }
            .accessibilityElement(children: .contain).accessibilityIdentifier("trip-trouble")
        }
    }

    @ViewBuilder
    private func worked(_ w: WholeTrip.Trouble.Worked?) -> some View {
        if let w {
            let text = "What worked: \(WholeTripLogic.worked(w, calendar: calendar))"
            if let c = model.charges?[w.chargeId] {
                NavigationLink {
                    ActivityDetailView(item: .charge(c), calendar: calendar, backTitle: "road trip")
                } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(text).themeText(.value, color: Theme.textBody).multilineTextAlignment(.leading)
                        Spacer(minLength: 0)
                        RowChevron()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            } else {
                Text(text).themeText(.value, color: Theme.textBody)
            }
        } else {
            Text("No session worked here.").themeText(.value, color: Theme.textBody)
        }
    }
}

/// The trip's drives, coloured by the way they went, and where it charged: a picture in the page that opens full screen on a tap.
private struct WholeTripMap: View {
    let routes: [ActivityMapModel.Drive]?
    let stops: [MapCharge]
    let failed: Bool

    var body: some View {
        if let routes {
            if !routes.isEmpty || !stops.isEmpty {
                ActivityMapView(drives: routes, charges: stops, filter: .all, interactive: false, label: "Map of this road trip")
                    .allowsHitTesting(false)
                    .frame(height: 300)
                    .opensFullScreenMap(enabled: true, title: "Road trip", recenterLabel: "Recenter on the trip") { recenter in
                        ActivityMapView(drives: routes, charges: stops, filter: .all, recenter: recenter, label: "Map of this road trip")
                    }
                    .accessibilityIdentifier("trip-map")
            }
        } else if !failed {
            ProgressView().frame(maxWidth: .infinity).frame(height: 300)
                .background(Theme.card.opacity(0.5), in: RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous))
        }
    }
}

/// One day: what it came to, its drives and charges, and the saved plan that covers it.
private struct WholeTripDayCard: View {
    let day: WholeTrip.Day
    let trip: WholeTrip
    let drives: [String: ActivityDrive]?
    let charges: [String: ActivityCharge]?
    let calendar: Calendar
    @Environment(AppState.self) private var state
    @State private var all = false

    var body: some View {
        let cost = WholeTripLogic.cost(day, of: trip, charges: charges)
        ThemeSection(title: WholeTripLogic.dayLabel(day.date)) {
            if day.driveIds.isEmpty && day.chargeIds.isEmpty {
                Text("No drives or charges started on this day.").themeText(.value, color: Theme.textSecondary)
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 12) {
                    Text(WholeTripLogic.facts(day, metric: NowFormat.usesMetric)).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
                    if !day.chargeIds.isEmpty, let text = cost.text {
                        Spacer(minLength: 0)
                        Text(text).themeText(.value, color: Theme.textPrimary).underline(cost.estimated, pattern: .dot).fixedSize()
                            .accessibilityLabel("Charging cost \(text)")
                    }
                }
                if !cost.notes.isEmpty { Text(cost.notes.joined(separator: ". ") + ".").themeText(.subline, color: Theme.textTertiary) }
                rows
                plan
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("trip-day-\(day.date)")
    }

    @ViewBuilder
    private var rows: some View {
        let items = WholeTripLogic.items(day, drives: drives ?? [:], charges: charges ?? [:])
        let unpriced = WholeTripLogic.chargeIDs(trip, code: "unpriced")
        ForEach(all ? items : Array(items.prefix(WholeTripLogic.dayRows))) { item in
            Divider().overlay(Theme.border)
            NavigationLink {
                ActivityDetailView(item: item, calendar: calendar, backTitle: "road trip")
            } label: {
                row(item, unpriced: unpriced)
            }
            .buttonStyle(.plain)
        }
        ShowMore(all: $all, hidden: items.count - WholeTripLogic.dayRows)
        if WholeTripLogic.hasFailedPlugIns(day, of: trip, charges: charges ?? [:]) {
            Text("Failed plug-ins on this day are under Charging trouble.").themeText(.subline, color: Theme.textTertiary)
        }
    }

    private func row(_ item: ActivityItem, unpriced: Set<String>) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(ActivityLogic.timeOfDay(item.startedAt, calendar: calendar)).themeText(.value, color: Theme.textBody)
            switch item {
            case .drive(let d):
                Text("Drive\(ActivityLogic.duration(d).map { ", \(WholeTripLogic.minutes($0 / 60))" } ?? "")").themeText(.value, color: Theme.textSecondary)
                Spacer(minLength: 8)
                Text(WholeTripLogic.distance(d.distanceMi, metric: NowFormat.usesMetric)).themeText(.value, color: Theme.textPrimary).fixedSize()
            case .charge(let c):
                VStack(alignment: .leading, spacing: 2) {
                    Text("\(ActivityLogic.chargeTitle(c)), \(Int(c.startSocPct.rounded()))% to \(Int(c.endSocPct.rounded()))%").themeText(.value, color: Theme.textSecondary)
                    if unpriced.contains(c.id) { Text("No price").themeText(.subline, color: Theme.estimate) }
                }
                Spacer(minLength: 8)
                if WholeTripLogic.hasMeteredEnergy(c) {
                    Text(WholeTripLogic.kwh(c.energyAddedKwh)).themeText(.value, color: Theme.textPrimary).underline(c.isEnergyEstimated, pattern: .dot).fixedSize()
                } else {
                    Text("No energy recorded").themeText(.subline, color: Theme.textTertiary)
                }
            }
            RowChevron()
        }
        .padding(.vertical, Theme.unit)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var plan: some View {
        switch WholeTripLogic.plan(day) {
        case .hidden:
            EmptyView()
        case .line(let text):
            Divider().overlay(Theme.border)
            Text(text).themeText(.subline, color: Theme.textTertiary)
        case .plans:
            ForEach(Array(day.plans.enumerated()), id: \.offset) { _, p in
                Divider().overlay(Theme.borderStrong)
                Text("Plan: \(p.name)\(p.day.map { $0 > 0 ? ", day \($0)" : "" } ?? "")").themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                if p.status == "suggested" {
                    Text("This looks like the plan for this day, but it isn't confirmed.\(state.isDemo ? "" : " Open it from your saved trips under Plan to confirm it.")")
                        .themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                }
                if let c = p.comparison {
                    if c.status == "in_progress" {
                        Text("We'll compare when you're home.").themeText(.value, color: Theme.textSecondary)
                    } else {
                        PlanVsActualFigures(comparison: WholeTripLogic.comparison(c), candidateMiles: nil)
                    }
                }
            }
        }
    }
}

/// The road trip's name, kept in the account. Saved empty, the trip goes by its dates again.
struct TripNameSheet: View {
    let dates: String
    let save: (String) async throws -> Void
    @State private var text: String
    @State private var saving = false
    @State private var problem: String?
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    init(name: String, dates: String, save: @escaping (String) async throws -> Void) {
        self.dates = dates
        self.save = save
        _text = State(initialValue: name)
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Trip name").themeText(.title).accessibilityAddTraits(.isHeader)
                TextField("Trip name", text: $text, prompt: Text(dates).foregroundColor(Theme.textTertiary))
                    .submitLabel(.done).autocorrectionDisabled().focused($focused)
                    .foregroundStyle(Theme.textPrimary)
                    .padding(.horizontal, 3 * Theme.unit).frame(minHeight: 44)
                    .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
                    .onChange(of: text) { _, new in
                        let kept = WholeTripLogic.clipped(new)
                        if kept != new { text = kept }
                    }
                    .onSubmit { submit() }
                    .accessibilityIdentifier("trip-name-field")
                Text("Leave it empty to use the dates.").themeText(.subline)
                if let problem { Text(problem).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("trip-name-problem") }
                Button { submit() } label: { Text(saving ? "Saving" : "Save").frame(maxWidth: .infinity) }.buttonStyle(ThemeButtonStyle()).disabled(saving)
                Button("Cancel") { dismiss() }.buttonStyle(ThemeSecondaryButtonStyle()).disabled(saving)
            }
            .padding(6 * Theme.unit)
        }
        .themePage()
        // One height: a sheet that grows with the keyboard moves Save from under the finger.
        .presentationDetents([.large])
        .interactiveDismissDisabled(saving)
        .onAppear { focused = true }
    }

    private func submit() {
        guard !saving else { return }
        saving = true
        problem = nil
        Task {
            defer { saving = false }
            do { try await save(text.trimmingCharacters(in: .whitespacesAndNewlines)); dismiss() } catch { problem = WholeTripLogic.nameFailure(error) }
        }
    }
}
