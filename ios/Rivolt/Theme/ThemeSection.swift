import SwiftUI

/// The one thing a titled card's header can do.
struct ThemeSectionAction {
    let label: String
    let id: String
    let run: () -> Void
}

/// The web's titled card: a header row with the title, a hairline, then the content. The same card surface as
/// `themeCard()`, with no outer padding of its own.
struct ThemeSection<Content: View>: View {
    let title: String
    /// A Pro feature: the public demo marks the title with a small "Pro" tag (nothing elsewhere).
    var pro = false
    /// A text button at the end of the header row.
    var action: ThemeSectionAction?
    /// A control for this card alone (a period picker): at the end of the header row, or on its own line under the title when the row is too narrow.
    var control: AnyView?
    @ViewBuilder var content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: Theme.unit)) : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 2 * Theme.unit))
            row {
                if let control {
                    ThemeTitleControlRow { heading; control }
                } else {
                    heading
                }
                if pro { ProTag() }
                if let action {
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    // A finger's height to tap; the row keeps its own.
                    Button(action: action.run) {
                        Text(action.label).font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body)).padding(.vertical, 13).contentShape(Rectangle())
                    }
                    .padding(.vertical, -13).foregroundStyle(Theme.accent).accessibilityIdentifier(action.id)
                }
            }
                .padding(.horizontal, 4 * Theme.unit).padding(.vertical, 2.5 * Theme.unit)
                .frame(maxWidth: .infinity, alignment: .leading)
            Rectangle().fill(Theme.border).frame(height: 1)
            VStack(alignment: .leading, spacing: 8) { content }
                .padding(4 * Theme.unit)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .themeCard(padding: 0)
    }

    private var heading: some View {
        Text(title)
            .font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body))
            .foregroundStyle(Theme.textBody)
            .accessibilityAddTraits(.isHeader)
    }
}
