import AuthenticationServices
import SwiftUI

/// The first screen's words. A new person sees what Rivolt is and can look around before being asked for an account.
enum FirstScreen {
    static let title = "Your Rivian's drives, charges and costs"
    static let demo = "Try the demo truck"
    static let demoCaption = "A sample truck with made-up data. No account needed."
    static let start = "Create account or sign in"
    /// Also says which server it is, when that is not rivolt.dev.
    static func startCaption(host: String) -> String { "One account for the app and \(host)." }
    static let ownServer = "Use your own server"
    static let ownServerCaption = "For a Rivolt you run yourself. Enter its https address."
    static let independent = "Not affiliated with Rivian."
}

/// The first screen: what Rivolt is, the demo, then the way to an account. Rivolt signs in through the server's own web sign-in (the
/// app never asks for a password); the server is rivolt.dev unless the user
/// chooses another under "Use your own server", which is checked before it's used.
///
/// One card on the page, as the web's sign-in page: the Rivolt mark, the
/// two actions and the small print, with the way to another server last.
struct LoginView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var webAuthenticationSession

    @State private var showOtherServer = false
    @State private var otherServer = ""
    @State private var isWorking = false
    @State private var message: String?
    /// What is wrong with the typed server address; shown under its field.
    @State private var serverError: String?

    var body: some View {
        GeometryReader { page in
            ScrollView {
                VStack(alignment: .leading, spacing: 5 * Theme.unit) {
                    header
                    VStack(alignment: .leading, spacing: 3 * Theme.unit) {
                        demoButton
                        signInButton
                        Text(FirstScreen.startCaption(host: state.serverURL.host ?? state.serverURL.absoluteString)).themeText(.caption).fixedSize(horizontal: false, vertical: true)
                        if let reason = unavailable?.errorDescription {
                            Text(reason).themeText(.subline, color: Theme.estimate)
                        }
                        if let message {
                            Text(message).themeText(.subline, color: Theme.textBody)
                        }
                    }
                    footer
                    otherServerSection
                }
                .themeCard(padding: 6 * Theme.unit)
                .padding(.horizontal, 4 * Theme.unit)
                .padding(.vertical, 10 * Theme.unit)
                .frame(minHeight: page.size.height) // the card is shorter than the screen: in the middle of it
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .themePage()
        .task { await state.refreshSignInStatus() }
    }

    // MARK: Parts

    private var header: some View {
        VStack(alignment: .leading, spacing: 4 * Theme.unit) {
            HStack(spacing: 2.5 * Theme.unit) {
                ThemeLogo(size: 28)
                Text("Rivolt").font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
            }
            // No "BETA" pill on the heading (the web login has none either).
            Text(FirstScreen.title).font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
            if let notice = state.signInNotice {
                Text(notice).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var signInButton: some View {
        Button {
            Task { await signIn() }
        } label: {
            ZStack {
                Text(FirstScreen.start).opacity(isWorking ? 0 : 1)
                if isWorking { ProgressView().tint(Theme.textSecondary) }
            }
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeSecondaryButtonStyle())
        // Disabled (the Theme's disabled look) when the server can't do app sign-in: no invitation to a tap that can't work.
        .disabled(isWorking || unavailable != nil)
    }

    /// Looks around a sample truck, no account needed (for a reviewer, or before you connect a Rivian).
    private var demoButton: some View {
        DemoEntryButton(disabled: isWorking) { state.enterDemo() }
    }

    private var otherServerSection: some View {
        VStack(alignment: .leading, spacing: 3 * Theme.unit) {
            Button {
                withAnimation(.easeOut(duration: Theme.motion)) { showOtherServer.toggle() }
            } label: {
                Text(FirstScreen.ownServer)
            }
            .buttonStyle(ThemeTextButtonStyle())
            .accessibilityValue(showOtherServer ? "Expanded" : "Collapsed")

            if showOtherServer {
                Text(FirstScreen.ownServerCaption).themeText(.caption).fixedSize(horizontal: false, vertical: true)
                TextField("Server address", text: $otherServer, prompt: Text(verbatim: "https://rivolt.example.com"))
                    .accessibilityLabel("Server address") // with a prompt, VoiceOver reads only the example
                    .font(Theme.sans(ThemeTokens.typeValue))
                    .foregroundStyle(Theme.textPrimary)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.done)
                    .onSubmit { Task { await checkServer() } }
                    .padding(.horizontal, 3 * Theme.unit)
                    .padding(.vertical, 2.5 * Theme.unit)
                    .background(Theme.background, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
                if let serverError {
                    Text(serverError).themeText(.subline, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
                }
                Button("Use this server") { Task { await checkServer() } }
                    .buttonStyle(ThemeSecondaryButtonStyle())
                    .disabled(isWorking || otherServer.isEmpty)
            }
        }
    }

    private var footer: some View {
        VStack(spacing: 1.5 * Theme.unit) {
            Text(FirstScreen.independent).themeText(.caption)
            // Only the links are underlined, as on the web; the dot between them isn't.
            HStack(spacing: 1.5 * Theme.unit) {
                Link("Privacy policy", destination: state.serverURL.appending(path: "privacy")).underline()
                Text("·").accessibilityHidden(true)
                Link("Terms", destination: state.serverURL.appending(path: "terms")).underline()
            }
            .font(Theme.sans(ThemeTokens.typeSubline))
            .foregroundStyle(Theme.textSecondary)
        }
        .frame(maxWidth: .infinity)
    }

    private var unavailable: SignInError? { state.signInStatus.unavailableReason }

    // MARK: Actions

    private func signIn() async {
        message = nil
        state.clearSignInNotice()
        isWorking = true
        defer { isWorking = false }
        do {
            try await state.signIn(with: SystemWebAuthenticator(session: webAuthenticationSession))
        } catch {
            message = error.localizedDescription
        }
    }

    private func checkServer() async {
        message = nil
        serverError = nil
        isWorking = true
        defer { isWorking = false }
        do {
            switch try await state.useServer(otherServer) {
            case .ready, .noAppSignIn:
                message = "Using \(state.serverURL.host ?? "that server")."
                showOtherServer = false
            case .notRivolt:
                serverError = SignInError.notRivolt.localizedDescription
            case .appTooOld:
                serverError = SignInError.updateApp.localizedDescription
            }
        } catch {
            serverError = error.localizedDescription
        }
    }
}
