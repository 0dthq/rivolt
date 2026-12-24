import AuthenticationServices
import SwiftUI

/// "Signed-in devices": the browsers and iPhones signed in to this account, with a way to sign out one you don't recognise,
/// or all the others at once. Reached from the account menu. This phone is marked and has no button here (Sign out in the menu does that,
/// and forgets its token). Signing out the others needs a new sign-in: a stolen phone could otherwise lock the owner out.
struct DevicesView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = DevicesModel()
    @State private var others = ConfirmedAction<Int>()

    var body: some View {
        SettingsStack {
            ScrollView {
                DevicesContent(model: model, others: others, canSignOutOthers: !state.isDemo, onSignOutOthers: signOutOthers,
                               onSignOut: { d in Task { await model.signOut(d, source: state.client) } },
                               onReload: { Task { await model.load(source: state.client) } },
                               onShowAll: { Task { await model.showAll(source: state.client) } })
                    .padding(4 * Theme.unit)
            }
            .themePage()
            .navigationTitle("Signed-in devices")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .task { await model.load(source: state.client) }
    }

    /// Runs to its end even if the screen closes.
    private func signOutOthers() {
        let client = state.client, flow = state.stepUpFlow(session)
        Task {
            await others.run(.signOutOthers, flow: flow, deletes: false) { try await client.signOutOthers(proof: $0) }
            await model.load(source: client)
        }
    }
}

/// The account's passkeys, each with a way to remove it. Left out when the server has passkeys off.
struct PasskeysSection: View {
    let model: PasskeysModel
    let removing: ConfirmedAction<String>
    var canChange = true
    let onRemove: (PasskeyEntry) -> Void
    var onRename: (PasskeyEntry, String) -> Void = { _, _ in }
    let onReload: () -> Void
    var now: Date = .now

    @State private var confirming: PasskeyEntry?
    @State private var naming: PasskeyEntry?
    @State private var newName = ""

    var body: some View {
        switch model.phase {
        case .off:
            EmptyView()
        case .loading:
            ThemeSection(title: "Passkeys") {
                HStack(spacing: 8) { ProgressView().tint(Theme.textSecondary); Text("Loading…").themeText(.value, color: Theme.textSecondary) }
            }
        case .failed(let words):
            ThemeSection(title: "Passkeys") {
                Text(words).themeText(.value, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
                Button("Try again", action: onReload).buttonStyle(ThemeSecondaryButtonStyle())
            }
        case .loaded(let list):
            ThemeSection(title: "Passkeys") {
                ForEach(Array(list.passkeys.enumerated()), id: \.element.id) { i, p in
                    if i > 0 { Divider().overlay(Theme.border) }
                    row(p)
                }
                if list.passkeys.isEmpty {
                    Text("No passkeys yet.").themeText(.value, color: Theme.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                switch removing.phase {
                case .confirming: words("Confirming it's you…", Theme.textSecondary)
                case .working: words("Removing…", Theme.textSecondary)
                case .done(let label): words("Removed “\(label)”. It may still be in the Passwords app on your devices; you can delete it there.", Theme.textPrimary)
                case .failed(let why): words(why, Theme.estimate)
                default: EmptyView()
                }
                if let problem = model.renameProblem { words(problem, Theme.estimate) }
                Text("Your password keeps working.").themeText(.caption)
            }
            .alert("Rename passkey", isPresented: Binding(get: { naming != nil }, set: { if !$0 { naming = nil } }), presenting: naming) { p in
                TextField("Name", text: $newName).accessibilityIdentifier("passkey.name")
                Button("Cancel", role: .cancel) {}
                Button("Save") { onRename(p, newName) }
            } message: { _ in
                Text("The name is only for you, to tell your passkeys apart.")
            }
            .confirmationDialog(confirming.map { "Remove “\($0.label)”?" } ?? "", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                                titleVisibility: .visible, presenting: confirming) { p in
                Button("Remove passkey", role: .destructive) { onRemove(p) }
                Button("Cancel", role: .cancel) {}
            } message: { _ in
                Text("You can't sign in with it after that. \(StepUpWords.signInFirst)")
            }
        }
    }

    private func row(_ p: PasskeyEntry) -> some View {
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            VStack(alignment: .leading, spacing: 2) {
                Text(p.label).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                Text(PasskeysModel.kind(p)).themeText(.subline, color: Theme.textTertiary)
                Text(PasskeysModel.detail(p, now: now)).themeText(.subline, color: Theme.textSecondary)
            }
            .accessibilityElement(children: .combine)
            if canChange {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 2 * Theme.unit) { buttons(p) }
                    VStack(alignment: .leading, spacing: 2 * Theme.unit) { buttons(p) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 3 * Theme.unit)
    }

    @ViewBuilder private func buttons(_ p: PasskeyEntry) -> some View {
        Button("Rename") { newName = p.label; naming = p }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .fixedSize()
            .disabled(removing.busy || model.renaming)
            .accessibilityLabel("Rename \(p.label)")
        Button("Remove") { confirming = p }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .fixedSize()
            .disabled(removing.busy || model.renaming)
            .accessibilityLabel("Remove \(p.label)")
    }

    private func words(_ text: String, _ color: Color) -> some View {
        Text(text).themeText(.subline, color: color).fixedSize(horizontal: false, vertical: true)
    }
}

/// Adds a passkey to this phone. The password leaves the field as it is sent, and goes when the app goes to the background.
struct AddPasskeySection: View {
    /// The account has as many as it can have.
    let full: Bool
    let onChange: () async -> Void
    @Environment(AppState.self) private var state
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.authorizationController) private var controller
    @State private var adding = PasskeyAdding()
    @State private var password = ""

    var body: some View {
        ThemeSection(title: "Add a passkey") {
            if state.passkeyCreator(controller).site(for: state.serverURL) == nil {
                line(PasskeyAdding.onlyRivolt, Theme.textSecondary)
            } else if full {
                line("Your account has as many passkeys as it can. Remove one to add another.", Theme.textSecondary)
            } else {
                line("Sign in with Face ID, Touch ID or your passcode in place of your password. Type your Rivolt password first.", Theme.textBody)
                LabeledBox(title: "Rivolt password") {
                    SecureField("Rivolt password", text: $password, prompt: Text("Password")).accessibilityLabel("Rivolt password")
                        .textContentType(.password).submitLabel(.go).onSubmit(add)
                        .settingsFieldBox()
                        .accessibilityIdentifier("passkey.password")
                }
                .disabled(adding.busy)
                switch adding.phase {
                case .added(let label): line("Added “\(label)”. We emailed you about it.", Theme.textPrimary)
                case .failed(let why): line(why, Theme.estimate).accessibilityIdentifier("passkey.problem")
                default: EmptyView()
                }
                Button(action: add) {
                    HStack(spacing: 2 * Theme.unit) {
                        if adding.busy { ProgressView().tint(Theme.textSecondary) }
                        Text(adding.busy ? "Adding…" : "Add a passkey to this iPhone")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(ThemeButtonStyle())
                .disabled(password.isEmpty || adding.busy)
                .accessibilityIdentifier("passkey.add")
            }
        }
        .onChange(of: scenePhase) { _, phase in if phase == .background { password = "" } }
        .onDisappear { password = "" }
    }

    private func line(_ text: String, _ color: Color) -> some View {
        Text(text).themeText(.value, color: color).fixedSize(horizontal: false, vertical: true)
    }

    /// Runs to its end even if the screen closes.
    private func add() {
        guard !adding.busy, !password.isEmpty else { return }
        let typed = password, server = state.serverURL, client = state.client, creator = state.passkeyCreator(controller)
        password = ""
        Task {
            await adding.add(password: typed, label: UIDevice.current.name, server: server, client: client, creator: creator)
            await onChange()
        }
    }
}

extension AppState {
    func passkeyCreator(_ controller: AuthorizationController) -> PasskeyCreator {
        #if DEBUG
        if UITestLaunch.directories != nil { return FixturePasskeyCreator() }
        #endif
        return SystemPasskeyCreator(controller: controller)
    }
}

/// The card and its states (apart from the sheet so a test can render each).
struct DevicesContent: View {
    let model: DevicesModel
    var others = ConfirmedAction<Int>()
    var canSignOutOthers = true
    var onSignOutOthers: () -> Void = {}
    let onSignOut: (SignedInDevice) -> Void
    let onReload: () -> Void
    var onShowAll: () -> Void = {}
    var now: Date = .now

    @State private var confirming: SignedInDevice?
    @State private var confirmingOthers = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4 * Theme.unit) {
            ThemeSection(title: "Where you're signed in") {
                switch model.loadState {
                case .loading:
                    HStack(spacing: 8) {
                        ProgressView().tint(Theme.textSecondary)
                        Text("Loading…").themeText(.value, color: Theme.textSecondary)
                    }
                case .failed(let words):
                    VStack(alignment: .leading, spacing: 12) {
                        Text(words).themeText(.value, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
                        Button("Try again", action: onReload).buttonStyle(ThemeSecondaryButtonStyle())
                    }
                case .loaded(let devices):
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(Array(devices.enumerated()), id: \.element.id) { i, d in
                            if i > 0 { Divider().overlay(Theme.border) }
                            row(d).padding(.vertical, 3 * Theme.unit)
                        }
                        if devices.isEmpty {
                            Text("No devices are signed in.").themeText(.value, color: Theme.textSecondary)
                        }
                    }
                    if model.hiddenWeb > 0 {
                        // The cut must not make the list look complete: say what is left out, and offer it.
                        HStack(spacing: 2 * Theme.unit) {
                            Text("\(model.hiddenWeb) older \(model.hiddenWeb == 1 ? "browser" : "browsers") not shown")
                                .themeText(.subline, color: Theme.textSecondary)
                            Button("Show all", action: onShowAll).font(Theme.sans(ThemeTokens.typeSubline)).tint(Theme.accent)
                        }
                    }
                    if let error = model.signOutError {
                        Text(error).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            footer
        }
        .confirmationDialog(confirming.map { "Sign out \(DevicesModel.name($0))?" } ?? "", isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
                            titleVisibility: .visible) {
            Button("Sign out", role: .destructive) {
                if let d = confirming { onSignOut(d) }
                confirming = nil
            }
            Button("Cancel", role: .cancel) { confirming = nil }
        } message: {
            Text("It will need to sign in again.")
        }
    }

    private func row(_ d: SignedInDevice) -> some View {
        RowOrStack(alignment: .top, spacing: 3 * Theme.unit) {
            VStack(alignment: .leading, spacing: 2) {
                RowOrStack(spacing: 2 * Theme.unit) {
                    Text(DevicesModel.name(d)).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    if d.current { ThemePill(text: d.kind == "app" ? "THIS IPHONE" : "THIS DEVICE", tone: .live) }
                }
                Text(DevicesModel.kindLabel(d)).themeText(.subline, color: Theme.textTertiary)
                let detail = DevicesModel.detail(d, now: now)
                if !detail.isEmpty { Text(detail).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
            }
            Spacer(minLength: 8)
            if !d.current {
                if model.signingOut == d.id {
                    ProgressView().tint(Theme.textSecondary)
                } else {
                    Button("Sign out") { confirming = d }
                        .buttonStyle(ThemeSecondaryButtonStyle())
                        .fixedSize()
                        .disabled(model.signingOut != nil)
                        .accessibilityLabel("Sign out \(DevicesModel.name(d))")
                }
            }
        }
        .accessibilityElement(children: .contain)
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            Text("These are the devices signed in to your Rivolt account. Sign out one you don't recognise.")
                .themeText(.caption).fixedSize(horizontal: false, vertical: true)
            if canSignOutOthers, case .loaded(let devices) = model.loadState, devices.contains(where: { !$0.current }) || model.hiddenWeb > 0 {
                ConfirmedButton(title: "Sign out all other devices", working: "Signing out…", model: others, destructive: true) { confirmingOthers = true }
                    .accessibilityIdentifier("devices.sign-out-others")
            }
            switch others.phase {
            case .done(let n): Text(DevicesModel.signedOut(n)).themeText(.subline, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
            case .failed(let why): Text(why).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
            default: EmptyView()
            }
        }
        .confirmationDialog("Sign out all other devices?", isPresented: $confirmingOthers, titleVisibility: .visible) {
            Button("Sign out all others", role: .destructive, action: onSignOutOthers)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Each will need to sign in again; this iPhone stays signed in. \(StepUpWords.signInFirst)")
        }
        .padding(.horizontal, Theme.unit)
    }
}
