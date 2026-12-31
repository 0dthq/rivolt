import SwiftUI

/// The milestone share card, the web's `buildMilestoneShareModel` (lib/shareCard.ts). Like the month card, the model is the privacy
/// guarantee: display text only, built from figures the screen already has, so no place, coordinate, id or vehicle can reach the image.
/// One drive is shared as a receipt (DriveReceipt).
extension MoneyShareCard {
    /// "rivolt-milestone-2026-10.png": the kind and the month, never a drive or a place.
    static func fileName(kind: String, date: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month], from: date)
        return String(format: "rivolt-%@-%04d-%02d.png", kind, c.year ?? 0, c.month ?? 0)
    }

    static func milestone(_ m: Milestone, calendar: Calendar) -> MoneyShareCard {
        var f = Date.FormatStyle(timeZone: calendar.timeZone).month(.wide).year()
        f.calendar = calendar
        // The server's words as given, but never a dollar figure: cost is opt-in on every card.
        let body = hasMoney(m.body) ? "" : m.body
        // The month rides in the top label so the sentence ends at its own full stop.
        return MoneyShareCard(eyebrow: "Milestone · \(m.achievedAt.formatted(f))", title: m.title, subtitle: body, stats: [], notes: [])
    }

    private static let money = try! NSRegularExpression(pattern: #"[$€£]\s?\d|\d\s?(USD|EUR|GBP|CAD)\b"#, options: [.caseInsensitive])

    static func hasMoney(_ s: String) -> Bool {
        money.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }
}

/// "Share a card" for one milestone: the preview and Share through the iOS share sheet. Made on the phone; nothing is uploaded or posted.
struct ShareCardSheet: View {
    let fileName: String
    let card: MoneyShareCard
    @Environment(\.dismiss) private var dismiss
    @State private var png: Data?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Group {
                        if let png, let image = UIImage(data: png) {
                            Image(uiImage: image).resizable().aspectRatio(1, contentMode: .fit)
                        } else {
                            Theme.shareCardBackground.aspectRatio(1, contentMode: .fit)
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
                    .accessibilityElement()
                    .accessibilityLabel("Preview of the card: \(([card.eyebrow, card.title, card.subtitle] + card.stats.map { "\($0.label) \($0.value)" } + card.notes).joined(separator: ", "))")

                    Text("Made on your device. Nothing is uploaded or posted.").themeText(.subline, color: Theme.textTertiary)
                    if let png {
                        ShareLink(item: MoneySharePNG(data: png, name: fileName),
                                  preview: SharePreview(card.title, image: Image(uiImage: UIImage(data: png) ?? UIImage()))) {
                            Text("Share")
                        }
                        .buttonStyle(ThemeButtonStyle())
                    }
                }
                .padding(4 * Theme.unit)
            }
            .background(ThemePageBackground().ignoresSafeArea())
            .navigationTitle("Share a card")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .task(id: card) { png = MoneyShareCardCanvas.png(card) }
        }
    }
}
