import SwiftUI

/// When the plug-in reminder fires: the level and the time of day, as in the web's Settings. Under its switch, only while that is on. Both belong to
/// the account, not to this iPhone. The phone's time zone goes with every save: the server sends no reminder without one.
struct PlugReminderSettings: View {
    let manager: NotificationManager
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<PlugReminderSetting>()
    @State private var homeSet: Bool?

    var body: some View {
        VStack(alignment: .leading, spacing: 3 * Theme.unit) {
            CardLoadView(model: model, what: "the reminder", onReload: reload) { saved in
                PlugReminderForm(saved: saved, model: model, homeSet: homeSet, onSave: { body in
                    Task { await model.save { try await state.client.setPlugReminder(body) } }
                })
                .id(saved) // the server's answer replaces what was typed
                SaveStatusView(model: model, savedText: { _ in "Reminder saved." }, onReload: reload)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .task { await load() }
    }

    private func reload() { Task { await load() } }

    private func load() async {
        await manager.storeReminderZone()
        await model.load { try await state.client.plugReminder() }
        homeSet = (try? await state.client.homeLocation())?.set
    }
}

enum PlugReminderLogic {
    /// What the server takes (internal/api/engagement_settings.go).
    static let levels = 5...95
    static let earliest = "07:00"
    static let latest = "22:00"

    static func body(level: Int, time: String, zone: String = TimeZone.current.identifier) -> PlugReminderBody {
        PlugReminderBody(plugThresholdPct: level, plugRemindAt: time, timezone: zone)
    }

    static func canSave(level: Int, time: String, saved: PlugReminderSetting) -> Bool {
        level != saved.plugThresholdPct || time != saved.plugRemindAt || !saved.timezoneStored
    }
}

struct PlugReminderForm: View {
    let saved: PlugReminderSetting
    let model: SettingsCardModel<PlugReminderSetting>
    /// nil: not known, so nothing is said.
    let homeSet: Bool?
    let onSave: (PlugReminderBody) -> Void
    @State private var level: Int
    @State private var time: String

    init(saved: PlugReminderSetting, model: SettingsCardModel<PlugReminderSetting>, homeSet: Bool?, onSave: @escaping (PlugReminderBody) -> Void) {
        self.saved = saved
        self.model = model
        self.homeSet = homeSet
        self.onSave = onSave
        _level = State(initialValue: saved.plugThresholdPct)
        _time = State(initialValue: saved.plugRemindAt)
    }

    var body: some View {
        Stepper(value: $level, in: PlugReminderLogic.levels, step: 5) {
            Text("Remind me below \(level)%").themeText(.value, color: Theme.textPrimary)
        }
        .frame(minHeight: 44)
        DatePicker(selection: Binding(get: { OffpeakForm.date(time) }, set: { time = OffpeakForm.time($0) }),
                   in: OffpeakForm.date(PlugReminderLogic.earliest)...OffpeakForm.date(PlugReminderLogic.latest), displayedComponents: .hourAndMinute) {
            Text("At").themeText(.value, color: Theme.textPrimary)
        }
        .environment(\.calendar, OffpeakForm.utc)
        .environment(\.timeZone, OffpeakForm.utc.timeZone)
        .frame(minHeight: 44)
        Text("Never more than one a day. The same level and time on all your devices.")
            .themeText(.caption).fixedSize(horizontal: false, vertical: true)
        if homeSet == false {
            Text("Set your home place in Settings first; the reminder only fires there.")
                .themeText(.caption, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
        }
        if !saved.timezoneStored {
            Text("Rivolt doesn't have your time zone yet, so it can't send this. Save to use this iPhone's.")
                .themeText(.caption, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
        }
        Button("Save reminder") { onSave(PlugReminderLogic.body(level: level, time: time)) }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .disabled(model.saveState == .saving || !PlugReminderLogic.canSave(level: level, time: time, saved: saved))
            .onChange(of: level) { model.clearStatus() }
            .onChange(of: time) { model.clearStatus() }
    }
}
