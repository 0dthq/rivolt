import SwiftUI

/// The account's mark, the same on the web and in the app: a circle with the first letter of the name the person signed in with. No picture
/// and no upload. Without a name (the demo, or a name with no letter or digit) the circle shows the plain figure.
enum AccountMark {
    static func initial(_ name: String?) -> String? {
        guard let c = name?.trimmingCharacters(in: .whitespacesAndNewlines).first(where: { $0.isLetter || $0.isNumber }) else { return nil }
        return String(c).uppercased()
    }

    /// The line's dot: green, amber for something to do, grey when there is nothing connected.
    enum Tone { case ok, warn, off }

    /// One line on how the Rivian sign-in is doing, the same words as the web's Settings; nil where the server has no Rivian sign-in, and while
    /// `refused` is nil for a signed-in account: whether Rivian lets it read the truck is still being asked, and a "connected" might be taken back.
    static func rivianLine(_ s: RivianStatus?, refused: Bool? = false) -> (tone: Tone, text: String)? {
        guard let s, s.enabled != false else { return nil }
        if s.paused == true { return (.warn, "Rivian connection paused by Rivolt") }
        if s.mfaPending == true { return (.warn, "Rivian is waiting for your verification code") }
        if s.needsReauth == true { return (.warn, "Rivian sign-in expired. Reconnect to keep recording") }
        guard s.authenticated == true else { return (.off, "Rivian is not connected") }
        guard let refused else { return nil }
        // Signed in, but Rivian does not let the account read the truck (Now's banner says what to do): nothing is being recorded.
        if refused { return (.warn, "Rivian isn't giving access to this truck") }
        guard let days = s.sessionDaysLeft else { return (.ok, "Rivian connected") }
        if days <= 0 { return (.warn, "Rivian connected · ends today") }
        return (days > 7 ? .ok : .warn, "Rivian connected · \(days) \(days == 1 ? "day" : "days") left")
    }
}

struct AccountAvatar: View {
    let name: String?
    var size: CGFloat = 30

    var body: some View {
        ZStack {
            Circle().fill(Theme.border)
            Circle().strokeBorder(Theme.textTertiary.opacity(0.5), lineWidth: 1)
            if let initial = AccountMark.initial(name) {
                Text(initial).font(Theme.sans(size * 0.44, .semibold)).foregroundStyle(Theme.textPrimary)
            } else {
                Image(systemName: "person.fill").font(.system(size: size * 0.46)).foregroundStyle(Theme.textSecondary)
            }
        }
        .frame(width: size, height: size)
        .dynamicTypeSize(.large)  // a mark, not text: the letter keeps to its circle at any text size
        .accessibilityHidden(true)
    }
}
