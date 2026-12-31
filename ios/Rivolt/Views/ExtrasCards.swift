import SwiftUI

/// A milestone the truck just reached: the server's title and body as given, one at a time, newest first.
struct MilestoneCard: View {
    let milestone: Milestone
    let failed: Bool
    var onShare: (() -> Void)?
    /// False in the demo, which can write nothing.
    var canHide = true
    let onHide: () -> Void

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: milestone.title).font(Theme.sans(ThemeTokens.typeValue, .semibold, relativeTo: .headline))
                    .foregroundStyle(Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text(verbatim: milestone.body).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
                if failed {
                    Text("Couldn't hide that just now. Try again.").themeText(.subline, color: Theme.estimate)
                }
            }
            Spacer(minLength: 8)
            VStack(alignment: .trailing, spacing: 8) {
                if let onShare {
                    Button("Share", action: onShare)
                        .font(Theme.sans(ThemeTokens.typeSubline, .regular, relativeTo: .footnote))
                        .foregroundStyle(Theme.textSecondary)
                        .accessibilityLabel("Share this milestone")
                }
                if canHide {
                    Button("Hide this", action: onHide)
                        .font(Theme.sans(ThemeTokens.typeSubline, .regular, relativeTo: .footnote))
                        .foregroundStyle(Theme.textSecondary)
                        .accessibilityLabel("Hide this milestone")
                }
            }
        }
        .themeCard(padding: 4 * Theme.unit)
    }
}

/// "Things you may not have turned on": each row only while that thing is off, with where to turn it on. Each
/// opens its own settings screen.
struct ThreeThingsCard: View {
    let rows: [ThreeThingsRow]
    let onOpen: (ThreeThingsRow) -> Void
    let onHide: () -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    static func heading(rows: Int) -> String {
        rows == 1 ? "One thing you may not have turned on" : "Things you may not have turned on"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .top, spacing: 12) {
                Text(Self.heading(rows: rows.count))
                    .font(Theme.sans(ThemeTokens.typeValue, .semibold, relativeTo: .headline))
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 8)
                Button("Hide this", action: onHide)
                    .font(Theme.sans(ThemeTokens.typeSubline, .regular, relativeTo: .footnote))
                    .foregroundStyle(Theme.textSecondary)
                    .accessibilityLabel("Hide this card")
            }
            ForEach(rows) { row in
                // The text on the left (it wraps) and the action on the right, as the web's; at accessibility sizes the
                // action drops below.
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
                layout {
                    text(row)
                    Button(row.cta) { onOpen(row) }.buttonStyle(ThemeSecondaryButtonStyle()).fixedSize()
                        .accessibilityLabel("\(row.cta), \(row.label)")
                }
                .padding(3 * Theme.unit)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
            }
        }
        .themeCard(padding: 4 * Theme.unit)
    }

    private func text(_ row: ThreeThingsRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(row.label).themeText(.value, color: Theme.textPrimary)
            // Wrap to the full hint at any text size, never cut it off with an ellipsis.
            Text(row.hint).themeText(.subline).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
