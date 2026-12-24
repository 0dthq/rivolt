import SwiftUI

/// The lease form's rules, apart from the view so a test can read them. A port of the web's `LeasePanel` and `validateLease`: the terms are kept in
/// miles, typed and shown in the person's own distance unit.
enum LeaseForm {
    static let kmPerMile = 1.609344
    static let distanceDecimals = 2
    static let rateDecimals = 4
    static let maxDistanceMi = 2_000_000.0
    static let maxOverage = 1000.0

    enum Field: Hashable { case start, end, allowed, odometer, overage }

    /// What is in the form, as typed. A date is nil until one is picked: a guessed date must never be saved as the person's.
    struct Draft: Equatable {
        var start: Date?
        var end: Date?
        var allowed = ""
        var odometer = ""
        var overage = ""
        var currency = "USD"
    }

    /// The terms are calendar days, so they are read and written in the Gregorian calendar whatever calendar the phone shows. Noon, so a
    /// day whose midnight is skipped by a clock change is still that day.
    static func calendar(_ zone: TimeZone = .current) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    static func date(_ day: String, zone: TimeZone = .current) -> Date? {
        let p = day.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        return calendar(zone).date(from: DateComponents(year: p[0], month: p[1], day: p[2], hour: 12))
    }

    static func day(_ date: Date, zone: TimeZone = .current) -> String {
        let c = calendar(zone).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    private static func text(_ v: Double, decimals: Int) -> String {
        let scale = pow(10, Double(decimals))
        let r = (v * scale).rounded() / scale
        return r == r.rounded() ? String(Int(r)) : String(r)
    }

    static func distanceText(_ mi: Double, metric: Bool) -> String { text(metric ? mi * kmPerMile : mi, decimals: distanceDecimals) }
    /// The rate is per mile; a person who reads kilometers sees it per kilometer.
    static func rateText(_ perMile: Double, metric: Bool) -> String { text(metric ? perMile / kmPerMile : perMile, decimals: rateDecimals) }

    static func draft(_ t: LeaseTerms?, metric: Bool, zone: TimeZone = .current) -> Draft {
        guard let t else { return Draft() }
        return Draft(start: date(t.startDate, zone: zone), end: date(t.endDate, zone: zone), allowed: distanceText(t.allowedMilesTotal, metric: metric),
                     odometer: distanceText(t.startOdometerMi, metric: metric), overage: rateText(t.overagePerMile, metric: metric), currency: t.currency)
    }

    private static func number(_ s: String, decimals: Int) -> Double? {
        guard !s.trimmingCharacters(in: .whitespaces).isEmpty, case .success(let v) = ChargePricingForm.parse(s, decimals: decimals) else { return nil }
        return v
    }

    /// What is wrong with each field (empty: it can be saved). In kilometers the saved figures have decimals, so the words say how many.
    static func errors(_ d: Draft, metric: Bool, zone: TimeZone = .current) -> [Field: String] {
        var e: [Field: String] = [:]
        if d.start == nil { e[.start] = "Pick the lease start date" }
        if let end = d.end {
            if let start = d.start, day(end, zone: zone) <= day(start, zone: zone) { e[.end] = "The end date must be after the start" }
        } else {
            e[.end] = "Pick the lease end date"
        }
        let k = metric ? kmPerMile : 1
        let unit = metric ? "kilometers" : "miles"
        if let v = number(d.allowed, decimals: distanceDecimals), v > 0, v / k <= maxDistanceMi {} else { e[.allowed] = "Enter the total \(unit) the lease allows, with up to \(distanceDecimals) decimals" }
        if let v = number(d.odometer, decimals: distanceDecimals), v / k <= maxDistanceMi {} else { e[.odometer] = "Enter the odometer at the lease start (0 or more), with up to \(distanceDecimals) decimals" }
        if let v = number(d.overage, decimals: rateDecimals), v * k <= maxOverage {} else { e[.overage] = "Enter the overage rate per \(metric ? "kilometer" : "mile") (0 if none), with up to \(rateDecimals) decimals" }
        return e
    }

    /// The terms to send, or nil while something is wrong. A figure that still reads as the saved one is sent as it was saved, so opening and saving
    /// in kilometers never moves the stored miles.
    static func terms(_ d: Draft, saved: LeaseTerms?, metric: Bool, zone: TimeZone = .current) -> LeaseTerms? {
        guard errors(d, metric: metric, zone: zone).isEmpty, let start = d.start, let end = d.end,
              let allowed = number(d.allowed, decimals: distanceDecimals), let odometer = number(d.odometer, decimals: distanceDecimals),
              let overage = number(d.overage, decimals: rateDecimals) else { return nil }
        let before = saved.map { draft($0, metric: metric, zone: zone) }
        let k = metric ? kmPerMile : 1
        return LeaseTerms(
            startDate: day(start, zone: zone), endDate: day(end, zone: zone),
            startOdometerMi: before?.odometer == d.odometer ? saved?.startOdometerMi ?? odometer / k : odometer / k,
            allowedMilesTotal: before?.allowed == d.allowed ? saved?.allowedMilesTotal ?? allowed / k : allowed / k,
            overagePerMile: before?.overage == d.overage ? saved?.overagePerMile ?? overage * k : overage * k,
            currency: d.currency)
    }

    static func currencies(_ saved: String?) -> [String] {
        ChargingRatesForm.currencies + (saved.map { ChargingRatesForm.currencies.contains($0) ? [] : [$0] } ?? [])
    }
}

/// The lease of one truck, read and changed on the phone: the web's Settings → Vehicle → Lease. The Truck screen's lease card is made from it.
struct LeaseSettingsView: View {
    /// The truck it opens on; nil opens on the account's first one.
    var vehicleID: String?
    @Environment(AppState.self) private var state
    @State private var vehicles: [Vehicle] = []
    /// The account has more trucks than this screen can offer (the plan leaves them out), so the one shown is named.
    @State private var someLeftOut = false
    @State private var truckID: String?
    @State private var problem: String?
    @State private var looked = false

    var body: some View {
        SettingsStack {
            ScrollView {
                ThemeSection(title: "Lease") {
                    VStack(alignment: .leading, spacing: 16) {
                        if vehicles.count > 1 {
                            LabeledBox(title: "Vehicle") {
                                WrappingMenuPicker(title: "Vehicle", chosen: vehicles.first { $0.id == truckID }.map(VehicleChoice.label) ?? "Pick a vehicle", selection: $truckID) {
                                    ForEach(vehicles) { Text(VehicleChoice.label($0)).tag(Optional($0.id)) }
                                }
                            }
                        } else if someLeftOut, let v = vehicles.first {
                            LabeledBox(title: "Vehicle") { Text(VehicleChoice.label(v)).themeText(.value) }
                        }
                        if let id = truckID {
                            LeaseOfTruck(vehicleID: id).id(id)
                        } else if let problem {
                            Text(problem).themeText(.value, color: Theme.estimate)
                            Button("Try again") { Task { await findTruck() } }.buttonStyle(ThemeSecondaryButtonStyle())
                        } else if looked {
                            Text("Connect your Rivian first; the lease is set per vehicle.").themeText(.value, color: Theme.textSecondary)
                        } else {
                            ProgressView().tint(Theme.textSecondary)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(4 * Theme.unit)
            }
            .themePage()
            .navigationTitle("Lease")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .task { await findTruck() }
    }

    private func findTruck() async {
        problem = nil
        do {
            // A truck the plan leaves out has no lease to read.
            let all = try await state.client.vehicles()
            vehicles = all.filter { $0.proLocked != true }
            someLeftOut = vehicles.count < all.count
            if truckID == nil { truckID = vehicles.first { $0.id == vehicleID }?.id ?? vehicles.first?.id }
            looked = true
        } catch {
            if !Task.isCancelled { problem = UserFacingError.words(error) }
        }
    }
}

/// One truck's lease, with its own model: an answer that comes late can never land on another truck's fields.
private struct LeaseOfTruck: View {
    let vehicleID: String
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<LeaseTerms?>()

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            CardLoadView(model: model, what: "the lease", onReload: reload) { saved in
                LeaseEditor(saved: saved, model: model, metric: NowFormat.usesMetric,
                            onSave: { t in save { try await state.client.setLease(vehicleID: vehicleID, terms: t) } },
                            onRemove: { save { try await state.client.deleteLease(vehicleID: vehicleID); return nil } },
                            onReload: reload)
                    .id(saved) // a new answer from the server starts the fields again from it
            }
        }
        .task { await load() }
    }

    private func load() async { await model.load { try await state.client.leaseTerms(vehicleID: vehicleID) } }
    private func reload() { Task { await load() } }
    /// Runs to its end even if the screen closes, then the lease card reads again.
    private func save(_ write: @escaping () async throws -> LeaseTerms?) {
        Task {
            await model.save(write)
            if model.saveState.mayHaveChanged { state.extrasChanged() }
        }
    }
}

struct LeaseEditor: View {
    let saved: LeaseTerms?
    let model: SettingsCardModel<LeaseTerms?>
    let metric: Bool
    let onSave: (LeaseTerms) -> Void
    let onRemove: () -> Void
    let onReload: () -> Void
    @State private var draft: LeaseForm.Draft
    @State private var errors: [LeaseForm.Field: String] = [:]
    @State private var confirmRemove = false
    @FocusState private var focused: Bool

    init(saved: LeaseTerms?, model: SettingsCardModel<LeaseTerms?>, metric: Bool,
         onSave: @escaping (LeaseTerms) -> Void, onRemove: @escaping () -> Void, onReload: @escaping () -> Void) {
        self.saved = saved; self.model = model; self.metric = metric
        self.onSave = onSave; self.onRemove = onRemove; self.onReload = onReload
        _draft = State(initialValue: LeaseForm.draft(saved, metric: metric))
    }

    private var unit: String { metric ? "km" : "mi" }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if saved == nil {
                Text("Enter your allowance and term to see projected \(metric ? "kilometers" : "miles") at lease return and the overage cost.")
                    .themeText(.subline).fixedSize(horizontal: false, vertical: true)
            }
            dateField("Lease start", $draft.start, .start)
            dateField("Lease end", $draft.end, .end)
            numberField("\(metric ? "Kilometers" : "Miles") allowed over the whole lease (\(unit))", $draft.allowed, .allowed, example: metric ? "e.g. 57936" : "e.g. 36000")
            numberField("Odometer at lease start (\(unit))", $draft.odometer, .odometer, example: "e.g. 12")
            numberField("Overage per \(unit)", $draft.overage, .overage, example: "e.g. 0.25",
                        hint: "What the lessor charges for each \(metric ? "kilometer" : "mile") over; 0 if none.")
            LabeledBox(title: "Currency") {
                Picker("Currency", selection: $draft.currency) {
                    ForEach(LeaseForm.currencies(saved?.currency), id: \.self) { Text($0).tag($0) }
                }
                .pickerStyle(.menu).tint(Theme.textPrimary).frame(minHeight: 44)
            }
            Button {
                focused = false
                errors = LeaseForm.errors(draft, metric: metric)
                if let t = LeaseForm.terms(draft, saved: saved, metric: metric) { onSave(t) } else {
                    AccessibilityNotification.Announcement("Not saved. \(errors.count == 1 ? "One field needs" : "\(errors.count) fields need") a change.").post()
                }
            } label: {
                Text(model.saveState == .saving ? "Saving…" : saved == nil ? "Add lease" : "Save lease").frame(maxWidth: .infinity)
            }
            .buttonStyle(ThemeButtonStyle())
            .disabled(model.saveState == .saving)
            if saved != nil {
                Button("Remove lease", role: .destructive) { confirmRemove = true }
                    .buttonStyle(ThemeSecondaryButtonStyle())
                    .disabled(model.saveState == .saving)
            }
            SaveStatusView(model: model, savedText: { $0 == nil ? "Lease removed." : "Saved. See it on Truck." }, onReload: onReload)
        }
        .onChange(of: draft) {
            model.clearStatus()
            if !errors.isEmpty { errors = LeaseForm.errors(draft, metric: metric) }
        }
        .confirmationDialog("Remove this lease?", isPresented: $confirmRemove, titleVisibility: .visible) {
            Button("Remove lease", role: .destructive) { onRemove() }
            Button("Keep it", role: .cancel) {}
        } message: {
            Text("The lease card goes from Truck, and its terms are deleted. You can enter them again.")
        }
    }

    @ViewBuilder
    private func problem(_ f: LeaseForm.Field) -> some View {
        if let e = errors[f] { Text(e).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true) }
    }

    private func dateField(_ title: String, _ value: Binding<Date?>, _ f: LeaseForm.Field) -> some View {
        LabeledBox(title: title) {
            if let d = value.wrappedValue {
                DatePicker(title, selection: Binding(get: { d }, set: { value.wrappedValue = $0 }), displayedComponents: .date)
                    .labelsHidden().datePickerStyle(.compact).tint(Theme.accent).frame(minHeight: 44)
            } else {
                Button("Pick a date") { value.wrappedValue = .now }.buttonStyle(ThemeSecondaryButtonStyle())
                    .accessibilityLabel("\(title), pick a date")
            }
            problem(f)
        }
    }

    private func numberField(_ title: String, _ value: Binding<String>, _ f: LeaseForm.Field, example: String, hint: String? = nil) -> some View {
        LabeledBox(title: title) {
            TextField(example, text: value).keyboardType(.decimalPad).focused($focused).settingsFieldBox().accessibilityLabel(title)
            if errors[f] != nil { problem(f) } else if let hint { Text(hint).themeText(.caption, color: Theme.textTertiary) }
        }
    }
}
