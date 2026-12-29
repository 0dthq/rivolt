import SwiftUI

/// Makes a road trip from the person's own drives and charges, or changes one (design key own_trips), as the web's page.
struct TripPickerView: View {
    /// Called with the saved trip's id, once this screen has closed.
    let onSaved: (String) -> Void
    @State private var model: TripPickerModel
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @FocusState private var titleFocused: Bool

    init(trip: WholeTrip?, vehicleID: String, earliest: Date?, calendar: Calendar, onSaved: @escaping (String) -> Void) {
        self.onSaved = onSaved
        _model = State(initialValue: TripPickerModel(trip: trip, vehicleID: vehicleID, earliest: earliest, calendar: calendar))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 16) {
                    if let t = model.trip, t.own == nil {
                        Text("Rivolt found this trip by itself. Saving makes your own version, which is listed instead.").themeText(.subline).fixedSize(horizontal: false, vertical: true)
                    }
                    details
                    list
                }
                .padding(4 * Theme.unit)
            }
            .scrollDismissesKeyboard(.interactively)
            .safeAreaInset(edge: .bottom, spacing: 0) { bar }
            .themePage()
            .navigationTitle(model.trip == nil ? "New road trip" : "Edit activities")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.tint(Theme.accent).disabled(model.saving).accessibilityIdentifier("trip-cancel") }
            }
        }
        .interactiveDismissDisabled(model.saving || model.hasChanges)
        .task(id: model.readKey) { await model.load(source: state.client) }
    }

    // MARK: Title and days

    private var details: some View {
        ThemeSection(title: "Trip") {
            VStack(alignment: .leading, spacing: 4) {
                Text("Title").themeText(.subline)
                TextField("Title", text: $model.title, prompt: Text("The dates, if left empty").foregroundColor(Theme.textTertiary))
                    .submitLabel(.done).autocorrectionDisabled().focused($titleFocused)
                    .foregroundStyle(Theme.textPrimary)
                    .padding(.horizontal, 3 * Theme.unit).frame(minHeight: 44)
                    .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
                    .accessibilityIdentifier("trip-pick-title")
            }
            if let first = model.first, let last = model.last {
                let from = min(model.earliest ?? .distantPast, first)
                DatePicker("First day", selection: Binding(get: { first }, set: { model.chooseFirst($0) }), in: from...max(model.today, first), displayedComponents: .date)
                    .accessibilityIdentifier("trip-pick-first")
                DatePicker("Last day", selection: Binding(get: { last }, set: { model.chooseLast($0) }), in: from...max(model.today, last), displayedComponents: .date)
                    .accessibilityIdentifier("trip-pick-last")
                Text(hint).themeText(.subline).fixedSize(horizontal: false, vertical: true)
            }
            if let gone = TripPickerLogic.missingBeforeSaving(model.trip?.own) {
                Text(gone).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
            }
        }
        .environment(\.calendar, model.calendar).environment(\.timeZone, model.calendar.timeZone)
        .tint(Theme.accent)
        .foregroundStyle(Theme.textBody)
    }

    private var hint: String {
        if model.tooLong { return "A road trip can cover at most \(TripPickerLogic.maxDays) days. Choose a later first day or an earlier last day." }
        if model.trip != nil { return "Tick what belongs to the trip. Days you add come ticked." }
        return model.chosen ? "Everything in these days is ticked. Untick what doesn't belong to the trip."
            : "Tick what belongs to the trip below, or change the first or last day to tick everything between them."
    }

    // MARK: Drives and charges

    @ViewBuilder
    private var list: some View {
        switch model.phase {
        case _ where model.tooLong:
            EmptyView()
        case .loading:
            ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(.top, 40)
        case .noDrives:
            Text(noDrives).themeText(.subline).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("trip-pick-none")
        case .failed(let limit?):
            ProLimitNote(limit: limit)
        case .failed(nil):
            Text("Couldn't load your drives and charges. What you ticked is kept.").themeText(.value, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
            Button("Try again") { Task { await model.load(source: state.client) } }.buttonStyle(ThemeSecondaryButtonStyle())
        case .loaded:
            if model.days.isEmpty { Text("No drives or charges in these days.").themeText(.subline) }
            ForEach(model.days) { TripPickerDay(day: $0, model: model) }
        }
    }

    private var noDrives: String {
        if let from = model.earliest, let day = PlanLogic.date(from) {
            return "There are no drives to pick since \(day), as far back as the free plan shows. Any older ones are kept, and Pro shows them."
        }
        return "There are no drives to pick yet. A road trip is made from drives that Rivolt recorded or that you imported."
    }

    // MARK: Save

    private var bar: some View {
        let picked = model.picked
        let drives = picked.filter { $0.kind == .drive }
        return VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            problem
            HStack(alignment: .center, spacing: 3 * Theme.unit) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(model.readFailed ? "The list isn't loaded" : picked.isEmpty ? "Nothing ticked" : TripPickerLogic.pickedText(picked)).themeText(.value, color: Theme.textBody)
                    if !drives.isEmpty { Text(WholeTripLogic.distance(drives.reduce(0) { $0 + ($1.miles ?? 0) }, metric: NowFormat.usesMetric)).themeText(.subline) }
                    if !picked.isEmpty && drives.isEmpty { Text("Tick at least one drive.").themeText(.subline, color: Theme.estimate) }
                    if model.tooMany {
                        Text("A road trip can hold at most \(TripPickerLogic.maxActivities) drives and charges. Untick some, or choose fewer days.").themeText(.subline, color: Theme.estimate)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine).accessibilityIdentifier("trip-picked")
                Spacer(minLength: 0)
                Button { save() } label: { Text(model.saving ? "Saving" : "Save trip") }
                    .buttonStyle(ThemeButtonStyle()).disabled(!model.canSave).fixedSize().accessibilityIdentifier("trip-save")
            }
        }
        .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 3 * Theme.unit)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.background)
        .overlay(alignment: .top) { Rectangle().fill(Theme.border).frame(height: 1) }
    }

    @ViewBuilder
    private var problem: some View {
        switch model.problem {
        case nil: EmptyView()
        case .limit(let limit): ProLimitNote(limit: limit)
        case .changed(let text), .other(let text):
            Text(text).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("trip-save-problem")
        }
    }

    private func save() {
        titleFocused = false
        Task {
            guard let id = await model.save(source: state.client) else { return }
            onSaved(id)
            dismiss()
        }
    }
}

/// One day of the list: a box for all of it, and one for each drive and charge.
private struct TripPickerDay: View {
    let day: TripPickerLogic.Day
    let model: TripPickerModel

    var body: some View {
        let free = day.activities.filter { model.takenBy($0) == nil }
        let on = free.filter(model.isPicked).count
        let label = WholeTripLogic.dayLabel(day.date)
        VStack(alignment: .leading, spacing: 0) {
            if free.isEmpty {
                Text(label).themeText(.value, color: Theme.textBody).frame(minHeight: 44).accessibilityAddTraits(.isHeader)
            } else {
                TickRow(mark: on == 0 ? .off : on == free.count ? .on : .some, name: "Everything on \(label)") { model.set(free, on < free.count) } label: {
                    Text(label).font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body)).foregroundStyle(Theme.textBody)
                    Spacer(minLength: 0)
                }
            }
            ForEach(day.rows) { r in
                Rectangle().fill(Theme.border).frame(height: 1)
                row(r)
            }
        }
        .padding(.horizontal, 4 * Theme.unit)
        .frame(maxWidth: .infinity, alignment: .leading)
        .themeCard(padding: 0)
        .accessibilityElement(children: .contain).accessibilityIdentifier("pick-day-\(day.date)")
    }

    @ViewBuilder
    private func row(_ r: TripPickerLogic.Row) -> some View {
        let taken = model.takenBy(r.activities[0])
        let on = r.activities.contains(where: model.isPicked)
        // Where nothing is ticked yet, a row must not look out of use.
        let bright = on || (!model.chosen && taken == nil)
        let text = TripPickerLogic.label(r), time = TripPickerLogic.time(r, calendar: model.calendar)
        let amount = TripPickerLogic.amount(r, metric: NowFormat.usesMetric)
        let inTrip = taken.map { TripPickerLogic.inTrip($0, calendar: model.calendar) }
        TickRow(mark: on ? .on : .off, name: [text, time, amount, inTrip].compactMap { $0 }.joined(separator: ", ")) { model.set(r.activities, !on) } label: {
            VStack(alignment: .leading, spacing: 2) {
                Text(text).themeText(.value, color: bright ? Theme.textPrimary : Theme.textTertiary)
                Text(time).themeText(.subline, color: bright ? Theme.textSecondary : Theme.textTertiary)
                if let inTrip { Text(inTrip).themeText(.subline, color: Theme.textSecondary) }
            }
            .multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            if let amount { Text(amount).themeText(.value, color: bright ? Theme.textPrimary : Theme.textTertiary).fixedSize() }
        }
        .disabled(taken != nil)
    }
}

/// Draws the row as it is: `.plain` fades a row that can't be ticked, and with it the line that says why.
private struct TickRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.6 : 1) }
}

/// A box and what it stands for; the whole row is the tap target. VoiceOver reads it as one switch.
private struct TickRow<Label: View>: View {
    enum Mark { case on, off, some }
    let mark: Mark
    let name: String
    let action: () -> Void
    @ViewBuilder let label: Label
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        Button(action: action) {
            HStack(alignment: .center, spacing: 3 * Theme.unit) {
                Image(systemName: mark == .on ? "checkmark.square.fill" : mark == .some ? "minus.square.fill" : "square")
                    .font(Theme.sans(ThemeTokens.typeTitle, .regular, relativeTo: .title3))
                    .foregroundStyle(mark == .off ? Theme.textSecondary : Theme.accent)
                    .opacity(isEnabled ? 1 : 0.4)
                label
            }
            .padding(.vertical, 2 * Theme.unit).frame(minHeight: 44).contentShape(Rectangle())
        }
        .buttonStyle(TickRowStyle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(mark == .on ? "ticked" : mark == .some ? "partly ticked" : "not ticked")
        .accessibilityAddTraits(.isToggle)
    }
}
