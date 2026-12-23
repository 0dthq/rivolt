#if DEBUG
import SwiftUI

/// Fixed screens for CI screenshots (`-rivolt-preview <name>` as a launch
/// argument): no network, no Keychain and no iOS prompts, so the simulator
/// shows the same thing every run, in light and in dark.
struct PreviewHost: View {
    enum Screen: String {
        case prompt, notifications, notificationsDenied = "notifications-denied"
        case signin, signinUnavailable = "signin-unavailable"
        case notificationsTest = "notifications-test"
        case notificationsReminder = "notifications-reminder"
        case acknowledgements, messages, passkeys
    }

    let screen: Screen

    /// The screen asked for on the launch line, if any.
    static var requested: Screen? {
        UserDefaults.standard.string(forKey: "rivolt-preview").flatMap(Screen.init(rawValue:))
    }

    var body: some View {
        switch screen {
        case .prompt:
            NavigationStack {
                VStack {
                    NotificationPromptCard(manager: .preview(authorization: .notDetermined, registered: false))
                        .padding()
                    Spacer()
                }
                .navigationTitle("Rivolt")
            }
        case .notifications:
            NotificationSettingsView(manager: .preview(authorization: .authorized, registered: true))
        case .notificationsDenied:
            NotificationSettingsView(manager: .preview(authorization: .denied, registered: false))
        case .notificationsTest:
            NotificationSettingsView(manager: .preview(authorization: .authorized, registered: true, test: .sent(1)))
        case .notificationsReminder:
            ScrollView {
                ThemeSection(title: "Notify me when…") {
                    PlugReminderForm(saved: PlugReminderSetting(plugThresholdPct: 40, plugRemindAt: "20:00", timezoneStored: false),
                                     model: SettingsCardModel(), homeSet: false, onSave: { _ in })
                }
                .padding(4 * Theme.unit)
            }
            .themePage()
        case .signin:
            LoginView().environment(AppState.preview(signIn: .available))
        case .signinUnavailable:
            LoginView().environment(AppState.preview(signIn: .unavailable(.notOnThisServer)))
        case .acknowledgements:
            AcknowledgementsView()
        case .messages:
            let kept = EngagementSetting(weeklyRecap: true, tripRecap: false, r2ArrivalMonth: "2027-03")
            NavigationStack {
                ScrollView {
                    VStack(spacing: 4 * Theme.unit) {
                        ThemeSection(title: "Recaps") {
                            VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                                RecapContent(saved: kept, model: SettingsCardModel(load: .loaded(kept), save: .saved(kept)), onSet: { _ in }, onReload: {})
                            }
                        }
                        ThemeSection(title: "Expecting an R2?") {
                            VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                                R2MonthForm(saved: kept, model: SettingsCardModel(), now: Date(timeIntervalSince1970: 1_798_000_000), onSet: { _ in })
                            }
                        }
                    }
                    .padding(4 * Theme.unit)
                }
                .themePage()
            }
        case .passkeys:
            ScrollView {
                PasskeysSection(model: .preview(PasskeyList(passkeys: [PasskeyEntry(id: "k1", label: "Example laptop", synced: true),
                                                                      PasskeyEntry(id: "k2", label: "A longer name for the key on the ring", synced: false)])),
                                removing: ConfirmedAction(), onRemove: { _ in }, onReload: {})
                    .padding(4 * Theme.unit)
            }
            .themePage()
        }
    }
}

extension AppState {
    /// A fixed sign-in state for simulator screenshots (no network is asked).
    static func preview(signIn: SignInStatus) -> AppState {
        let s = AppState()
        s.setPreviewSignIn(signIn)
        return s
    }
}
#endif
