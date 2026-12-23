import SwiftUI

/// The monthly statement email, turned on and off on the phone (the web's Settings → Notifications → Monthly statement).
struct StatementEmailView: View {
    @Environment(AppState.self) private var state
    @State private var model = SettingsCardModel<StatementEmailSetting>()

    var body: some View {
        SettingsStack {
            ScrollView {
                ThemeSection(title: "Monthly statement") {
                    VStack(alignment: .leading, spacing: 16) {
                        CardLoadView(model: model, what: "the setting", onReload: reload) { saved in
                            StatementEmailContent(saved: saved, model: model, onSet: { on in
                                // The phone's zone goes with it, so the 1st of the month is the person's own.
                                Task {
                                    await model.save { try await state.client.setStatementEmail(enabled: on, timeZone: TimeZone.current.identifier) }
                                    if model.saveState.mayHaveChanged { state.extrasChanged() }
                                }
                            }, onReload: reload)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(4 * Theme.unit)
            }
            .themePage()
            .navigationTitle("Monthly statement")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .task { await model.load { try await state.client.statementEmail() } }
    }

    private func reload() { Task { await model.load { try await state.client.statementEmail() } } }
}

struct StatementEmailContent: View {
    let saved: StatementEmailSetting
    let model: SettingsCardModel<StatementEmailSetting>
    let onSet: (Bool) -> Void
    let onReload: () -> Void

    var body: some View {
        if saved.available {
            // It shows what the server has: a refused change leaves the switch where it was.
            Toggle(isOn: Binding(get: { saved.enabled }, set: { onSet($0) })) {
                Text("Monthly statement by email").themeText(.value, color: Theme.textPrimary)
            }
            .tint(Theme.accent)
            .disabled(model.saveState == .saving)
            Text("On the 1st of each month we'll email last month's cost, split and biggest charges. Off by default.")
                .themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
            SaveStatusView(model: model, savedText: { $0.enabled ? "On. The next one comes on the 1st." : "Off. No more statements." }, onReload: onReload)
        } else {
            Text("The monthly statement isn't available for this account.").themeText(.value, color: Theme.textSecondary)
        }
    }
}
