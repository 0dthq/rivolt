import SwiftUI

/// The account's mark, the same on the web and in the app: a circle with the first letter of the name the person signed in with. No picture
/// and no upload. Without a name (the demo, or a name with no letter or digit) the circle shows the plain figure.
enum AccountMark {
    static func initial(_ name: String?) -> String? {
        guard let c = name?.trimmingCharacters(in: .whitespacesAndNewlines).first(where: { $0.isLetter || $0.isNumber }) else { return nil }
        return String(c).uppercased()
    }

    /// One line on how the Rivian connection is doing, the same words as the web's Settings; nil where the server has no Rivian sign-in.
    static func rivianLine(_ s: RivianStatus?) -> (ok: Bool, text: String)? {
        guard let s, s.enabled != false else { return nil }
        if s.paused == true { return (false, "Rivian connection paused by Rivolt") }
        if s.mfaPending == true { return (false, "Rivian is waiting for your verification code") }
        if s.needsReauth == true { return (false, "Rivian sign-in expired. Reconnect to keep recording") }
        guard s.authenticated == true else { return (false, "Rivian is not connected") }
        guard let days = s.sessionDaysLeft else { return (true, "Rivian connected") }
        if days <= 0 { return (false, "Rivian connected · sign-in ends today") }
        return (days > 7, "Rivian connected · sign-in lasts \(days) more \(days == 1 ? "day" : "days")")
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
        .accessibilityHidden(true)
    }
}
