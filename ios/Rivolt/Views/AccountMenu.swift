import SwiftUI

enum AccountMenuLogic {
    /// What VoiceOver says, and the least a tap target is (Apple's 44 pt).
    static let settingsLabel = "Settings"
    static let tapSize: CGFloat = 44
}

/// The account's circle at the end of every screen's top bar: one tap opens Settings (which holds Sign out too). Refreshing is pull-to-refresh on
/// the screen itself. The demo keeps its own short menu (nothing to change, nothing to sign out of). Each screen only places it.
struct AccountMenu: View {
    @Environment(AppState.self) private var state
    @Environment(\.openURL) private var openURL
    /// The truck the vehicle and notification settings are for (the Live Activity switch is per truck).
    var vehicleID: String?
    /// The demo menu's Refresh; nil when the screen has nothing to refresh by hand. The signed-in bar has no Refresh button (pull to refresh).
    var onRefresh: (() -> Void)?
    /// Called when the Settings sheet closes, so a screen that shows something saved there can read it again.
    var onSettingsClosed: (() -> Void)?

    @AppStorage(AppearanceChoice.storageKey) private var appearance = AppearanceChoice.defaultChoice
    @State private var showSettings = false
    @State private var showAcknowledgements = false
    @State private var showAbout = false

    var body: some View {
        HStack(spacing: 0) {
            if state.isDemo {
                DemoPill()
                menu
            } else {
                // Settings is one tap from every screen (owner decision).
                settingsButton
            }
        }
        .sheet(isPresented: $showSettings, onDismiss: { onSettingsClosed?() }) { SettingsView(vehicleID: vehicleID).followsAppearance() }
    }

    private var settingsButton: some View {
        Button { showSettings = true } label: {
            // The account's circle with its initial, as the web's header; a fixed size, so it stays inside its tap square at any text size.
            AccountAvatar(name: state.signedInName, size: 30)
                .frame(width: AccountMenuLogic.tapSize, height: AccountMenuLogic.tapSize)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(AccountMenuLogic.settingsLabel)
        .accessibilityIdentifier("settings-button")
    }

    private var menu: some View {
        Menu {
            if let onRefresh {
                Button("Refresh", action: onRefresh)
            }
            // The demo reads only: no notifications, no rates to change, no connection to a Rivian.
            Picker("Appearance", selection: $appearance) {
                ForEach(AppearanceChoice.allCases) { Text($0.title).tag($0) }
            }
            Button("Privacy policy") { openURL(SitePageRef.privacy.url(on: state.serverURL)) }
            Button("Terms") { openURL(SitePageRef.terms.url(on: state.serverURL)) }
            Button("About the demo") { showAbout = true }
            Button("Acknowledgements") { showAcknowledgements = true }
            Divider()
            Button(state.demoResumesAccount ? "Back to my account" : FirstScreen.start) { state.leaveDemo() }
        } label: {
            AccountAvatar(name: nil, size: 30)
                .frame(width: AccountMenuLogic.tapSize, height: AccountMenuLogic.tapSize)
                .contentShape(Rectangle())
        }
        .accessibilityLabel("Account")
        .sheet(isPresented: $showAbout) { DemoAboutSheet().followsAppearance() }
        .sheet(isPresented: $showAcknowledgements) { AcknowledgementsView().followsAppearance() }
    }
}
