import MessageUI
import SafariServices
import SwiftUI

/// Opens every link of the app over the app, whatever screen it is on: the root's `openURL` action, which `Link`, a link inside a text and `openURL(_:)`
/// all use, in sheets too. It presents from the controller on top, so a link in a sheet opens over that sheet and closing it comes back there.
@MainActor
enum InAppLinks {
    static func action(_ state: AppState) -> OpenURLAction {
        OpenURLAction { url in open(url, state: state) ? .handled : .systemAction }
    }

    /// False: the system opens it.
    static func open(_ url: URL, state: AppState) -> Bool {
        guard let top = topController() else { return false }
        switch AppLink.of(url, server: state.serverURL) {
        case .page(let ref):
            present(SitePageView(ref: ref, server: state.serverURL, fetch: { try await state.sitePage($0) }), state: state, from: top)
        case .plan:
            // The demo has no plan to change.
            guard !state.isDemo else { return true }
            present(ProPaywallView(plan: PlanLogic.state(state.lastMe), window: FreeWindow(state.lastMe)), state: state, from: top)
        case .settings(let row):
            guard let screen = settingsScreen(row) else { return false }
            present(screen, state: state, from: top)
        case .mail(let address):
            guard MFMailComposeViewController.canSendMail() else { return false } // no Mail account: the person's own mail app
            let mail = MFMailComposeViewController()
            mail.setToRecipients([address])
            mail.mailComposeDelegate = MailDone.shared
            top.present(mail, animated: true)
        case .web(let page):
            top.present(SFSafariViewController(url: page), animated: true)
        case .system:
            // A page of our own site the app has no screen for: over the app, not in place of it.
            guard ["https", "http"].contains(url.scheme?.lowercased()) else { return false }
            top.present(SFSafariViewController(url: url.absoluteURL), animated: true)
        }
        return true
    }

    private static func settingsScreen(_ row: SettingsLogic.Row) -> AnyView? {
        switch row {
        case .export: return AnyView(ExportDataView())
        case .deleteHistory: return AnyView(DeleteHistoryView())
        case .rivian: return AnyView(RivianSignInView())
        case .passkeys: return AnyView(PasskeysView())
        case .recaps: return AnyView(RecapSettingsView())
        case .r2Month: return AnyView(R2MonthView())
        case .outsideTemperature: return AnyView(OutsideTemperatureView())
        case .receipts: return AnyView(RivianReceiptsView())
        default: return nil
        }
    }

    private static func present(_ view: some View, state: AppState, from top: UIViewController) {
        // A controller of its own starts with an empty environment: the state and this action are handed on.
        let content = view.followsAppearance().modifier(ClosesWithTheScreensUnder(presenter: top))
        top.present(UIHostingController(rootView: content.environment(state).environment(\.openURL, action(state))), animated: true)
    }

    /// The controller on top of the window in front; nil when there is no window.
    static func topController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
        guard var top = scene?.windows.first(where: \.isKeyWindow)?.rootViewController ?? scene?.windows.first?.rootViewController else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        return top
    }
}

/// SwiftUI closes its own sheets when the screens under them change (the demo opens, a sign-in ends). It doesn't know the ones presented here, which
/// would stay in front of the new screens: they close themselves.
private struct ClosesWithTheScreensUnder: ViewModifier {
    @Environment(AppState.self) private var state
    weak var presenter: UIViewController?

    func body(content: Content) -> some View {
        content.onChange(of: state.phase) { presenter?.dismiss(animated: true) }
    }
}

/// Closes the mail sheet, sent or not.
private final class MailDone: NSObject, MFMailComposeViewControllerDelegate {
    static let shared = MailDone()
    func mailComposeController(_ controller: MFMailComposeViewController, didFinishWith result: MFMailComposeResult, error: Error?) {
        controller.dismiss(animated: true)
    }
}
