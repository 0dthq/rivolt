import SwiftUI

/// What a signed-in account with no truck sees, in place of four empty tabs: what Rivolt needs, the sign-in to
/// their Rivian, and the sample truck to look around meanwhile.
enum Onboarding {
    enum Gate: Equatable { case loading, noTruck, hasTruck }

    /// What the vehicle list says. A failed read is not "no truck": the screens show their own error and retry.
    static func gate(vehicles: [Vehicle]?) -> Gate {
        guard let vehicles else { return .hasTruck }
        return vehicles.isEmpty ? .noTruck : .hasTruck
    }

    static let title = "Connect your Rivian"
    /// The older one-paragraph screen's words; the guided step below replaced it where the server says nothing about discovery.
    static let explanation = "Rivolt records the drives, charges and costs of your own Rivian, so it needs your Rivian account. Your Rivian password is used once, to sign in to Rivian, and is never stored. The app only reads your truck's data: it can't unlock or control your truck."
    static let sampleCaption = "No Rivian yet, or just curious? The sample truck shows what Rivolt does, with made-up data."

    // The guided step: what Rivolt does with the connection, then the three steps.
    static let lead = "Rivolt records the drives, charges and costs of your own Rivian. To start, connect the Rivian account your truck is on."
    /// What a new truck shows at once and what comes later (the web's SignupChoice says the same).
    static let rightAway = "Battery, range and where it's parked show up right away. Drives and charges are recorded from then on."
    static let trial = "30 days free, no card."
    static let reassurance = ["The app only reads.", "It can't unlock or control your truck.", "Your Rivian password isn't stored."]
    static let steps = [
        "Tap Connect and sign in with the email and password of your Rivian app.",
        "If Rivian sends you a code, enter it on the next screen.",
        "Your truck shows up here.",
    ]
    static let connect = "Connect"
    static let demo = "Try the demo truck first"
    /// The trial line, only for an account whose trial starts with its first truck: not where the server does not bill, nor for an account that
    /// has another plan or has used its trial.
    static func trialLine(for plan: PlanState) -> String? {
        if case .trial(endsOn: nil, endsDay: nil) = plan { return trial }
        return nil
    }
    static let demoCaption = "A sample truck with made-up data. Nothing you do there is saved, and you can connect yours any time."
}

/// Decides, once signed in, between the app and the connect screen. While the list is loading it shows a spinner; if the read
/// fails it shows the app, whose screens have their own error and retry.
struct SignedInGate: View {
    @Environment(AppState.self) private var state
    @Environment(\.scenePhase) private var scenePhase
    @State private var gate = Onboarding.Gate.loading
    /// Why there is no truck yet, when the server says (nil: it does not, and the older screen stands).
    @State private var discovery: DiscoveryView?
    /// Plain words under the card after a tap the server refused; replaced by the next tap.
    @State private var notice: String?

    var body: some View {
        Group {
            if state.termsRequired {
                TermsUpdatedView()
            } else if state.recordingPaused {
                // The Pro-only model: recording is paused and the data routes answer 402, so the paused view stands in for every data screen.
                PausedView()
            } else {
            switch gate {
            case .loading:
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Theme.background)
            case .noTruck:
                NoTruckView(discovery: discovery, notice: notice, onCheck: { await check(askRivian: discovery?.kind == .noVehicles || discovery?.kind == .looking, tapped: true) })
            case .hasTruck:
                AppShell()
            }
            }
        }
        .task { await check() }
        .task(id: discovery?.kind == .looking) {
            while discovery?.kind == .looking, !Task.isCancelled {
                try? await Task.sleep(for: Self.lookAgainEvery)
                if Task.isCancelled { return }
                await check()
            }
        }
        // Terms accepted in the app: on to the truck or the connect step.
        .onChange(of: state.termsRequired) { _, required in
            if !required { Task { await check() } }
        }
        // Subscribed while paused: look at the vehicles again, on to the app.
        .onChange(of: state.recordingPaused) { _, paused in
            if !paused { Task { await check() } }
        }
        .onChange(of: state.rivianRevision) { Task { await check() } }
        // Back in the app, perhaps after connecting on the web: look again.
        .onChange(of: scenePhase) { _, new in
            if new == .active, gate == .noTruck || state.termsRequired { Task { await check() } }
        }
    }

    /// askRivian: the "Check again" tap on "none". The server only looks again about once a day, so the tap asks Rivian now (as the web's Settings
    /// does) before reading the list; a failure there still re-reads. A server that does not hold the account asks the one that does and answers
    /// 503 with Retry-After: that is "checking", so the tap waits the Retry-After, reads, and shows "looking" (with its half-minute re-read) until
    /// the owner's answer lands. The automatic checks never ask Rivian.
    private func check(askRivian: Bool = false, tapped: Bool = false) async {
        await state.recheckTerms()
        if state.termsRequired || state.recordingPaused { return }
        var ownerAsked = false
        var refused: String?
        if askRivian {
            do { _ = try await state.client.refreshRivianVehicles() } catch APIError.server(status: 503, _, let after?) {
                ownerAsked = true
                try? await Task.sleep(for: .seconds(min(max(after, 1), 15)))
            } catch { refused = VehicleDiscoveryState.notice(forRefresh: error) }
        }
        let list = try? await state.client.vehicles()
        gate = Onboarding.gate(vehicles: list)
        guard gate == .noTruck else { notice = nil; discovery = nil; return }
        var answer: VehicleDiscovery?
        var failure: Error?
        do { answer = try await state.client.vehicleDiscovery() } catch { failure = error }
        let found = VehicleDiscoveryState.from(answer, error: failure)
        // A vehicle turned up since the list was read: look at the list again.
        if found == .found, let again = try? await state.client.vehicles() { gate = Onboarding.gate(vehicles: again) }
        let next = (found == .empty && ownerAsked ? VehicleDiscoveryState.looking : found)?.view
        // The tap's own refusal stays; a background re-read that moves the card to another kind drops an older one.
        if tapped { notice = refused } else if next?.kind != discovery?.kind { notice = nil }
        discovery = next
    }

    /// While the server is still looking, the screen asks again every half minute.
    static let lookAgainEvery: Duration = .seconds(30)
}

struct NoTruckView: View {
    @Environment(AppState.self) private var state
    var discovery: DiscoveryView?
    var notice: String?
    var onCheck: () async -> Void
    @State private var checking = false
    /// The plan this account carries, read once: `.off` (billing off, a self-hosted server, a failed read) shows no Pro entry.
    @State private var plan: PlanState = .off
    @State private var freeWindow: FreeWindow = .unknown
    @State private var showPro = false
    @State private var signInToRivian = false

    var body: some View {
        ScrollView {
            NoTruckContent(onConnect: { signInToRivian = true }, discovery: discovery, notice: notice, checking: checking,
                           trial: Onboarding.trialLine(for: plan),
                           onCheck: { Task { checking = true; await onCheck(); checking = false } },
                           onSample: { state.enterDemoFromAccount() },
                           onPro: plan == .off ? nil : { showPro = true })
        }
        .task {
            let me = try? await state.readMe()
            plan = PlanLogic.state(me)
            freeWindow = FreeWindow(me)
        }
        .sheet(isPresented: $signInToRivian) { RivianSignInView().followsAppearance() }
        .sheet(isPresented: $showPro) { ProPaywallView(plan: plan, window: freeWindow).followsAppearance() }
        .themePage()
        .safeAreaInset(edge: .top, spacing: 0) { ThemeTopBar { AccountMenu() } }
    }
}

struct NoTruckContent: View {
    var onConnect: () -> Void
    /// What the server says about finding the vehicles (looking, none, reauth); nil shows the older "Connect your Rivian" screen.
    var discovery: DiscoveryView?
    var notice: String?
    var checking = false
    /// "30 days free, no card." where that is what this account gets.
    var trial: String?
    var onCheck: () -> Void
    var onSample: () -> Void
    /// Opens the Rivolt Pro sheet (the one in Settings). nil where the server does not bill: an account without a Rivian can still see its plan,
    /// and App Review, whose account has no Rivian, reaches the purchase from here.
    var onPro: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 4 * Theme.unit) {
            if discovery == nil { guided } else { discoveryCard }
        }
        .padding(6 * Theme.unit)
        .frame(maxWidth: .infinity, alignment: .leading)
        .themeCard(padding: 0)
        .padding(4 * Theme.unit)
    }

    /// A new account with no Rivian yet: what Rivolt does with it, the reassurance, three steps, Connect, and the demo truck.
    @ViewBuilder private var guided: some View {
        Text(Onboarding.title).font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
            .accessibilityAddTraits(.isHeader)
        Text(Onboarding.lead).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
        Text(Onboarding.rightAway).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            ForEach(Onboarding.reassurance, id: \.self) { line in
                HStack(alignment: .firstTextBaseline, spacing: 2 * Theme.unit) {
                    AppIconView(.included, size: ThemeTokens.typeSubline * 1.2, relativeTo: .footnote).foregroundStyle(Theme.accent)
                        .accessibilityHidden(true)
                    Text(line).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("connect.reassurance")
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            ForEach(Array(Onboarding.steps.enumerated()), id: \.offset) { i, step in
                HStack(alignment: .firstTextBaseline, spacing: 2 * Theme.unit) {
                    Text("\(i + 1).").themeText(.subline, color: Theme.textSecondary).monospacedDigit()
                    Text(step).themeText(.subline, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityElement(children: .combine)
            }
        }
        Button(action: onConnect) {
            Text(Onboarding.connect).frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeButtonStyle())
        .accessibilityIdentifier("connect.open")
        if let trial {
            Text(trial).themeText(.subline, color: Theme.textBody).frame(maxWidth: .infinity)
        }
        Button(action: onSample) {
            Text(Onboarding.demo).frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeSecondaryButtonStyle())
        .accessibilityIdentifier("connect.demo")
        Text(Onboarding.demoCaption).themeText(.caption).fixedSize(horizontal: false, vertical: true)
        if let notice { Text(notice).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
        Divider().overlay(Theme.border).padding(.vertical, Theme.unit)
        Button(action: onCheck) {
            Text(checking ? "Checking…" : "I've connected it, check again").frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeSecondaryButtonStyle())
        .disabled(checking)
        if let onPro {
            Button(action: onPro) {
                Text("Rivolt Pro").frame(maxWidth: .infinity)
            }
            .buttonStyle(ThemeSecondaryButtonStyle())
        }
    }

    /// The server says where finding the vehicles stands (looking, none, reconnect): its words, as before.
    @ViewBuilder private var discoveryCard: some View {
        Text(discovery?.title ?? Onboarding.title).font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
            .accessibilityAddTraits(.isHeader)
        Text(discovery?.body ?? Onboarding.explanation).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
        // Looking: wait (Check again asks Rivian now, as in none). None and reconnect: the Rivian sign-in.
        if discovery?.kind != .looking {
            Button(action: onConnect) {
                Text(discovery?.action ?? Onboarding.connect).frame(maxWidth: .infinity)
            }
            .buttonStyle(ThemeButtonStyle())
            .accessibilityIdentifier("connect.open")
        }
        if let notice { Text(notice).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
        Button(action: onCheck) {
            Text(checking ? "Checking…" : VehicleDiscoveryCopy.check).frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeSecondaryButtonStyle())
        .disabled(checking)
        Divider().overlay(Theme.border).padding(.vertical, Theme.unit)
        Text(Onboarding.sampleCaption).themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
        Button(action: onSample) {
            Text("See the sample truck").frame(maxWidth: .infinity)
        }
        .buttonStyle(ThemeSecondaryButtonStyle())
        if let onPro {
            Button(action: onPro) {
                Text("Rivolt Pro").frame(maxWidth: .infinity)
            }
            .buttonStyle(ThemeSecondaryButtonStyle())
        }
    }
}
