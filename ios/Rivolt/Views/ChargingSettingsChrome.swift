import SwiftUI

/// What the three charging cards (off-peak, networks, planner defaults) share: the boxed field, the loading and failed states, and
/// the line that says how a save went.
extension View {
    /// A text field's box, as the home-rate field draws it.
    func settingsFieldBox() -> some View {
        self
            .font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body))
            .foregroundStyle(Theme.textPrimary)
            .padding(.horizontal, 12).frame(minHeight: 44)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
    }
}

/// A label above a control, in the label style.
struct LabeledBox<Content: View>: View {
    let title: String
    @ViewBuilder var content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title).themeText(.label)
            content
        }
    }
}

/// The system's menu picker, except at the accessibility text sizes, where that one cuts a long choice: there the closed menu writes the chosen
/// one out whole, over more lines. VoiceOver reads the title, then the choice, in both.
struct WrappingMenuPicker<Value: Hashable, Choices: View>: View {
    let title: String
    /// The chosen one's words, as the closed menu shows them.
    let chosen: String
    @Binding var selection: Value
    @ViewBuilder var choices: Choices
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        if typeSize.isAccessibilitySize {
            wrapping
        } else {
            Picker(title, selection: $selection) { choices }.pickerStyle(.menu).tint(Theme.textPrimary).frame(minHeight: 44)
        }
    }

    private var wrapping: some View {
        Menu {
            Picker(title, selection: $selection) { choices }.pickerStyle(.inline).labelsHidden()
        } label: {
            HStack(spacing: 6) {
                Text(chosen).themeText(.value, color: Theme.textPrimary).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                AppIconView(.pickerMenu, size: 13, relativeTo: .caption2).foregroundStyle(Theme.textSecondary)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
            .opacity(isEnabled ? 1 : 0.5)
        }
        .accessibilityLabel(title)
        .accessibilityValue(chosen)
    }
}

/// Side by side while the text is normal, one under the other at the accessibility sizes, where a shared row would cut the words.
struct RowOrStack<Content: View>: View {
    var alignment: VerticalAlignment = .center
    var spacing: CGFloat = 12
    @ViewBuilder var content: Content
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing)) : AnyLayout(HStackLayout(alignment: alignment, spacing: spacing))
        layout { content }
    }
}

/// Loading, failed (with Try again) and loaded states of a card that reads one thing.
struct CardLoadView<Value: Equatable, Content: View>: View {
    let model: SettingsCardModel<Value>
    /// "the schedule", for "Couldn't load the schedule."
    let what: String
    let onReload: () -> Void
    @ViewBuilder var content: (Value) -> Content

    var body: some View {
        switch model.loadState {
        case .loading:
            HStack(spacing: 8) {
                ProgressView().tint(Theme.textSecondary)
                Text("Loading…").themeText(.value, color: Theme.textSecondary)
            }
        case .failed:
            Text("Couldn't load \(what).").themeText(.value, color: Theme.estimate)
            Button("Try again", action: onReload).buttonStyle(ThemeSecondaryButtonStyle())
        case .loaded(let v):
            content(v)
        }
    }
}

/// How the last save went: saving, saved (with the server's own answer in words), or why not, in plain words. A server that doesn't
/// let the app change this says so.
struct SaveStatusView<Value: Equatable>: View {
    let model: SettingsCardModel<Value>
    let savedText: (Value) -> String
    let onReload: () -> Void

    var body: some View {
        Group {
            switch model.saveState {
            case .idle:
                EmptyView()
            case .saving:
                HStack(spacing: 8) {
                    ProgressView().tint(Theme.textSecondary)
                    Text("Saving…").themeText(.value, color: Theme.textSecondary)
                }
            case .saved(let v):
                Label { Text(savedText(v)) } icon: { AppIconView(.done, size: 20) }.themeText(.value, color: Theme.textPrimary)
            case .failed(let e):
                VStack(alignment: .leading, spacing: 8) {
                    Label { Text(e.message) } icon: { AppIconView(.warning, size: 20) }.themeText(.value, color: Theme.estimate)
                    if e == .unknown { Button("Reload", action: onReload).buttonStyle(ThemeSecondaryButtonStyle()) }
                }
            }
        }
        .onChange(of: model.saveState) { _, new in
            switch new {
            case .saved(let v): AccessibilityNotification.Announcement(savedText(v)).post()
            case .failed(let e): AccessibilityNotification.Announcement(e.message).post()
            default: break
            }
        }
    }
}
