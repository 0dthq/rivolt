import AuthenticationServices
import SwiftUI

/// Settings, Rivian account: connect a Rivian, sign in again, or use another Rivian account. Also the sheet behind every Connect and Reconnect.
struct RivianSignInView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = RivianSignInModel()
    @State private var status: RivianStatus?
    @State private var email = ""
    @State private var password = ""
    @State private var code = ""
    @State private var disconnecting = ConfirmedAction<Void>()
    @State private var askDisconnect = false
    @FocusState private var focus: Field?

    private enum Field { case email, password, code }

    var body: some View {
        SettingsSheet(title: RivianSignInWords.title) {
            if state.isDemo {
                line(StepUpWords.demo, color: Theme.textSecondary)
            } else {
                switch model.step {
                case .account: account
                case .code(let email): codeEntry(email)
                case .done(let email, let vehicles): done(email, vehicles)
                }
            }
        }
        .interactiveDismissDisabled(model.working != nil || disconnecting.busy)
        .task {
            guard !state.isDemo, let s = try? await state.client.rivianStatus() else { return }
            status = s
            if email.isEmpty, focus != .email { email = s.email ?? "" }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background { password = ""; model.forgetPassword() }
        }
        .onChange(of: model.step) { _, step in
            code = ""
            if case .code = step { focus = .code }
        }
        // The screens underneath look again once this one is closed, so that what it found stays readable.
        .onDisappear {
            password = ""
            if model.isConnected || wasDisconnected || disconnecting.problem != nil { state.rivianConnected() }
        }
    }

    @ViewBuilder private var account: some View {
        if let now = RivianSignInWords.status(status) { line(now, color: status?.needsReauth == true ? Theme.estimate : Theme.textPrimary) }
        line(RivianSignInWords.intro)
        LabeledBox(title: "Rivian email") {
            TextField("Rivian email", text: $email, prompt: Text(verbatim: "name@example.com")).accessibilityLabel("Rivian email")
                .textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                .focused($focus, equals: .email).submitLabel(.next).onSubmit { focus = .password }
                .settingsFieldBox()
                .accessibilityIdentifier("rivian.email")
        }
        LabeledBox(title: "Rivian password") {
            SecureField("Rivian password", text: $password, prompt: Text("Password")).accessibilityLabel("Rivian password")
                .textContentType(.password)
                .focused($focus, equals: .password).submitLabel(.go).onSubmit { signIn() }
                .settingsFieldBox()
                .accessibilityIdentifier("rivian.password")
        }
        .disabled(model.working != nil)
        if status?.authenticated == true || status?.needsReauth == true { line(RivianSignInWords.otherAccount, color: Theme.textSecondary) }
        messages
        button(signInLabel, id: "rivian.sign-in", off: email.trimmingCharacters(in: .whitespaces).isEmpty || password.isEmpty || disconnecting.busy) { signIn() }
        disconnect
    }

    private var wasDisconnected: Bool { if case .done = disconnecting.phase { return true } else { return false } }

    @ViewBuilder private var disconnect: some View {
        if RivianSignInWords.canDisconnect(status) {
            OnOffCard(words: .rivianExpiry, read: { try await $0.rivianExpiryEmail() }, write: { try await $0.setRivianExpiryEmail($1) })
            ThemeSection(title: "Disconnect") {
                VStack(alignment: .leading, spacing: 3 * Theme.unit) {
                    line(RivianSignInWords.disconnectWarning)
                    if let problem = disconnecting.problem { line(problem, color: Theme.estimate).accessibilityIdentifier("rivian.disconnect-problem") }
                    ConfirmedButton(title: "Disconnect Rivian", working: "Disconnecting…", model: disconnecting, destructive: true,
                                    disabled: model.working != nil) { askDisconnect = true }
                        .accessibilityIdentifier("rivian.disconnect")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .confirmationDialog(RivianSignInWords.disconnectQuestion, isPresented: $askDisconnect, titleVisibility: .visible) {
                Button("Yes, disconnect Rivian", role: .destructive) { runDisconnect() }
                Button("Cancel", role: .cancel) {}
            } message: {
                Text("\(RivianSignInWords.disconnectWarning) \(StepUpWords.signInFirst)")
            }
        } else if wasDisconnected {
            line(RivianSignInWords.disconnected, color: Theme.textPrimary)
        }
    }

    /// Runs to its end even if the screen closes.
    private func runDisconnect() {
        let client = state.client, flow = state.stepUpFlow(session)
        password = ""
        focus = nil
        Task {
            await disconnecting.run(.disconnectRivian, flow: flow, deletes: false) { try await client.disconnectRivian(proof: $0) }
            // Read again also after a failure: an answer that was lost may have been a yes.
            if let s = try? await client.rivianStatus() {
                status = s
                if disconnecting.problem != nil, s.authenticated == false { disconnecting.finish(()) }
            } else if wasDisconnected { status = nil }
        }
    }

    private var signInLabel: String {
        switch model.working {
        case .confirming: return "Confirming it's you…"
        case .signingIn: return "Signing in to Rivian…"
        default: return "Sign in to Rivian"
        }
    }

    @ViewBuilder private func codeEntry(_ email: String) -> some View {
        line(RivianSignInWords.codeIntro)
        line(email, color: Theme.textSecondary)
        LabeledBox(title: "Code") {
            TextField("Code", text: $code, prompt: Text("123456")).accessibilityLabel("Code")
                .textContentType(.oneTimeCode).keyboardType(.numberPad).autocorrectionDisabled()
                .focused($focus, equals: .code)
                .settingsFieldBox()
                .accessibilityIdentifier("rivian.code")
        }
        messages
        button(model.working == .checkingCode ? "Checking the code…" : "Continue", id: "rivian.send-code", off: code.trimmingCharacters(in: .whitespaces).isEmpty) {
            let typed = code, client = state.client
            Task { await model.sendCode(typed, client: client) }
        }
        Button("Start again") { model.startOver() }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .disabled(model.working != nil)
            .accessibilityIdentifier("rivian.start-over")
    }

    @ViewBuilder private func done(_ email: String, _ vehicles: Int?) -> some View {
        Text("Connected").font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
            .accessibilityAddTraits(.isHeader)
        line(email, color: Theme.textSecondary)
        line(RivianSignInWords.found(vehicles), color: Theme.textPrimary)
        button("Done", id: "rivian.done", off: false) { dismiss() }
    }

    @ViewBuilder private var messages: some View {
        if let note = model.note { line(note, color: Theme.textPrimary) }
        if let problem = model.problem { line(problem, color: Theme.estimate).accessibilityIdentifier("rivian.problem") }
    }

    private func button(_ title: String, id: String, off: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 2 * Theme.unit) {
                if model.working != nil { ProgressView().tint(Theme.textSecondary) }
                Text(title)
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeButtonStyle())
        .disabled(off || model.working != nil)
        .accessibilityIdentifier(id)
    }

    private func line(_ text: String, color: Color = Theme.textBody) -> some View {
        Text(text).themeText(.value, color: color).fixedSize(horizontal: false, vertical: true)
    }

    /// The field is cleared as the password is sent; runs to its end even if the screen closes.
    private func signIn() {
        guard model.working == nil, !email.trimmingCharacters(in: .whitespaces).isEmpty, !password.isEmpty else { return }
        let mail = email, typed = password, flow = state.stepUpFlow(session)
        password = ""
        focus = nil
        Task { await model.signIn(email: mail, password: typed, flow: flow) }
    }
}
