import AuthenticationServices
import SwiftUI

/// The emails and notifications an account asks for: the weekly and the trip recap, and the setup emails (the web's Settings → Notifications).
struct RecapSettingsView: View {
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<EngagementSetting>()

    var body: some View {
        SettingsSheet(title: SettingsLogic.Row.recaps.title) {
            ThemeSection(title: "Recaps") {
                VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                    CardLoadView(model: model, what: "the recaps", onReload: reload) { saved in
                        RecapContent(saved: saved, model: model, onSet: set, onReload: reload)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            OnOffCard(words: .setupEmails, read: { try await $0.setupEmails() }, write: { try await $0.setSetupEmails($1) })
        }
        .task { await load() }
    }

    private func reload() { Task { await load() } }
    private func load() async { await model.load { try await state.client.engagement() } }
    private func set(_ body: RecapBody) { Task { await model.save { try await state.client.setRecap(body) } } }
}

struct RecapContent: View {
    let saved: EngagementSetting
    let model: SettingsCardModel<EngagementSetting>
    let onSet: (RecapBody) -> Void
    let onReload: () -> Void

    var body: some View {
        // Each switch shows what the server has: a refused change leaves it where it was.
        SettingSwitch(title: "Weekly recap by email",
                      note: "One short email on Monday with last week's miles, energy, cost and efficiency, and your lease pace if you track one. Skipped on weeks with no driving.",
                      on: saved.weeklyRecap, busy: model.saveState == .saving) { onSet(RecapBody(weeklyRecap: $0, timezone: TimeZone.current.identifier)) }
        if let trip = saved.tripRecap {
            SettingSwitch(title: "Trip recap",
                          note: "A notification after you drive a saved trip, showing how it went against the plan. It comes to the devices that have notifications on.",
                          on: trip, busy: model.saveState == .saving) { onSet(RecapBody(tripRecap: $0, timezone: TimeZone.current.identifier)) }
        }
        SaveStatusView(model: model, savedText: { _ in "Saved." }, onReload: onReload)
    }
}

/// One switch with a line on what it does.
struct SettingSwitch: View {
    let title: String
    let note: String
    let on: Bool
    let busy: Bool
    let onSet: (Bool) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.unit) {
            Toggle(isOn: Binding(get: { on }, set: { onSet($0) })) {
                Text(title).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
            }
            .tint(Theme.accent)
            .disabled(busy)
            Text(note).themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// The settings that are one switch on a route of their own.
struct OnOffWords {
    let section: String
    let title: String
    let note: String

    static let setupEmails = OnOffWords(section: "Setup emails", title: "Welcome and setup reminder emails",
                                        note: "A welcome email and up to two setup reminders until your truck is connected.")
    static let rivianExpiry = OnOffWords(section: "Expiry reminder", title: "Email me before the connection expires", note: "Sent 7 days and 1 day ahead.")
    static let outsideTemperature = OnOffWords(section: "Outside temperature", title: "Show outside temperature",
                                               note: "Rivian doesn't report it, so Rivolt looks it up from Open-Meteo using your truck's location rounded to about 11 km, at most every 30 minutes and only while you have Rivolt open. Off by default.")
}

/// Reads and changes one of them. A server without the setting (404) shows nothing.
struct OnOffCard: View {
    let words: OnOffWords
    let read: (APIClient) async throws -> OnOffSetting
    let write: (APIClient, Bool) async throws -> OnOffSetting
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<OnOffSetting>()
    @State private var missing = false

    var body: some View {
        // A view of its own while missing: `task` runs only on something that is there.
        VStack(spacing: 0) {
            if !missing {
                ThemeSection(title: words.section) {
                    VStack(alignment: .leading, spacing: 3 * Theme.unit) {
                        CardLoadView(model: model, what: "the setting", onReload: { Task { await load() } }) { saved in
                            SettingSwitch(title: words.title, note: words.note, on: saved.enabled, busy: model.saveState == .saving) { on in
                                Task { await model.save { try await write(state.client, on) } }
                            }
                            SaveStatusView(model: model, savedText: { $0.enabled ? "On." : "Off." }, onReload: { Task { await load() } })
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .task { await load() }
    }

    private func load() async {
        await model.load {
            do { return try await read(state.client) } catch APIError.server(404, _, _) {
                missing = true
                throw APIError.server(status: 404, message: "")
            }
        }
    }
}

struct OutsideTemperatureView: View {
    var body: some View {
        SettingsSheet(title: SettingsLogic.Row.outsideTemperature.title) {
            OnOffCard(words: .outsideTemperature, read: { try await $0.outsideTemperature() }, write: { try await $0.setOutsideTemperature($1) })
        }
    }
}

// MARK: R2 delivery

/// The month an R2 is expected: one email that month, then the server deletes it (the web's Settings → Notifications → R2 delivery reminder).
struct R2MonthView: View {
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<EngagementSetting>()

    var body: some View {
        SettingsSheet(title: SettingsLogic.Row.r2Month.title) {
            ThemeSection(title: "Expecting an R2?") {
                VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                    CardLoadView(model: model, what: "the reminder", onReload: reload) { saved in
                        R2MonthForm(saved: saved, model: model, onSet: { body in Task { await model.save { try await state.client.setR2Month(body) } } })
                            .id(saved) // the server's answer replaces what was picked
                        SaveStatusView(model: model, savedText: { R2MonthLogic.saved($0.r2ArrivalMonth) }, onReload: reload)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .task { await load() }
    }

    private func reload() { Task { await load() } }
    private func load() async { await model.load { try await state.client.engagement() } }
}

enum R2MonthLogic {
    /// This month through this many ahead: what the server takes (internal/api/engagement_settings.go, r2ArrivalWindowMonths).
    static let ahead = 24

    static let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    /// The server counts months in UTC.
    static func months(now: Date = .now) -> [String] {
        let first = utc.date(from: utc.dateComponents([.year, .month], from: now))!
        return (0...ahead).map { i in
            let c = utc.dateComponents([.year, .month], from: utc.date(byAdding: .month, value: i, to: first)!)
            return String(format: "%04d-%02d", c.year!, c.month!)
        }
    }

    /// "March 2027".
    static func name(_ month: String) -> String {
        let p = month.split(separator: "-").compactMap { Int($0) }
        guard p.count == 2, let d = utc.date(from: DateComponents(year: p[0], month: p[1])) else { return month }
        return d.formatted(Date.FormatStyle(locale: Locale(identifier: "en_US"), calendar: utc, timeZone: utc.timeZone).month(.wide).year())
    }

    static func saved(_ month: String?) -> String {
        month.map { "We'll send one email in \(name($0))." } ?? "Reminder removed."
    }
}

struct R2MonthForm: View {
    let saved: EngagementSetting
    let model: SettingsCardModel<EngagementSetting>
    let onSet: (R2MonthBody) -> Void
    private let months: [String]
    @State private var month: String

    init(saved: EngagementSetting, model: SettingsCardModel<EngagementSetting>, now: Date = .now, onSet: @escaping (R2MonthBody) -> Void) {
        self.saved = saved
        self.model = model
        self.onSet = onSet
        let offered = R2MonthLogic.months(now: now)
        months = offered
        _month = State(initialValue: saved.r2ArrivalMonth.flatMap { offered.contains($0) ? $0 : nil } ?? offered[0])
    }

    var body: some View {
        Text("Tell us the month you expect delivery and we'll send one email that month with the connect steps, and only one. Change or delete the month here; we delete it after the email goes.")
            .themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
        Picker(selection: $month) {
            ForEach(months, id: \.self) { Text(R2MonthLogic.name($0)).tag($0) }
        } label: { Text("Delivery month").themeText(.value, color: Theme.textPrimary) }
            .pickerStyle(.navigationLink)
            .frame(minHeight: 44)
            .accessibilityIdentifier("r2.month")
            .onChange(of: month) { model.clearStatus() }
        Button(saved.r2ArrivalMonth == nil ? "Remind me that month" : "Save month") { send(month) }
            .buttonStyle(ThemeButtonStyle())
            .disabled(model.saveState == .saving || month == saved.r2ArrivalMonth)
        if saved.r2ArrivalMonth != nil {
            Button("Delete the month") { send(nil) }
                .buttonStyle(ThemeSecondaryButtonStyle())
                .disabled(model.saveState == .saving)
        }
    }

    private func send(_ m: String?) { onSet(R2MonthBody(month: m, timezone: TimeZone.current.identifier)) }
}

// MARK: Rivian charging receipts

/// What Rivian billed (the web's "Rivian charging receipts" card), and the way to turn it off, which deletes what was stored.
struct RivianReceiptsView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = SettingsCardModel<ReceiptsSetting>()
    @State private var turningOff = ConfirmedAction<Void>()
    @State private var ask = false

    var body: some View {
        SettingsSheet(title: SettingsLogic.Row.receipts.title) {
            ThemeSection(title: "Rivian charging receipts") {
                VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                    CardLoadView(model: model, what: "the setting", onReload: reload) { saved in
                        line("Rivolt can read the charging sessions Rivian has billed to your account: amount, energy, times, vendor, city and, away from home, the charger's name. Public charging then shows what you actually paid. We never ask for your payment card or address.")
                        if saved.optIn { on(saved) } else { off(saved) }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .confirmationDialog("Turn off and delete receipts?", isPresented: $ask, titleVisibility: .visible) {
                    Button("Turn off and delete receipts", role: .destructive) { turnOff() }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("This deletes the receipts Rivolt stored. Charges that show a billed amount or receipt energy go back to Rivolt's own figures. Your drives and charges stay. \(StepUpWords.signInFirst)")
                }
            }
        }
        .task { await load() }
    }

    @ViewBuilder private func on(_ saved: ReceiptsSetting) -> some View {
        line("Reading receipts is on.", color: Theme.textPrimary)
        if !saved.available { line("Rivolt isn't reading receipts at the moment, so nothing new is fetched. You can still turn this off, which deletes the stored ones.", color: Theme.estimate) }
        if let problem = turningOff.problem { line(problem, color: Theme.estimate) }
        ConfirmedButton(title: "Turn off", working: "Turning off…", model: turningOff, destructive: true) { ask = true }
            .accessibilityIdentifier("receipts.off")
    }

    @ViewBuilder private func off(_ saved: ReceiptsSetting) -> some View {
        if case .done = turningOff.phase { line("Off. The stored receipts are deleted.", color: Theme.textPrimary) }
        // The server switches it off before it deletes, so a failure can leave it off with the receipts still stored.
        if let problem = turningOff.problem {
            line("Reading is off, but the stored receipts may not be deleted. \(problem)", color: Theme.estimate)
            ConfirmedButton(title: "Delete them again", working: "Deleting…", model: turningOff, destructive: true) { ask = true }
                .accessibilityIdentifier("receipts.delete-again")
        }
        line("Off unless you turn it on. Turning it off later deletes the stored receipts.", color: Theme.textSecondary)
        Button("Read my Rivian receipts") {
            turningOff.reset()
            Task {
                await model.save { try await state.client.setRivianReceipts(true) }
                if model.saveState.mayHaveChanged { state.chargePricingChanged() }
            }
        }
        .buttonStyle(ThemeButtonStyle())
        .disabled(model.saveState == .saving || turningOff.busy || !saved.available)
        .accessibilityIdentifier("receipts.on")
        if case .failed = model.saveState { SaveStatusView(model: model, savedText: { _ in "" }, onReload: reload) }
    }

    private func line(_ text: String, color: Color = Theme.textBody) -> some View {
        Text(text).themeText(.value, color: color).fixedSize(horizontal: false, vertical: true)
    }

    private func reload() { Task { await load() } }
    private func load() async { await model.load { try await state.client.rivianReceipts() } }

    /// Runs to its end even if the screen closes.
    private func turnOff() {
        let state = state, flow = state.stepUpFlow(session)
        Task {
            await turningOff.run(.receiptsOff, flow: flow, deletes: false) { _ = try await state.client.setRivianReceipts(false, proof: $0) }
            if case .ready = turningOff.phase {} else { state.chargePricingChanged() } // also after a failure: the answer may have been lost
            await load()
        }
    }
}
