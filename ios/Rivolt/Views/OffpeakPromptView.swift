import SwiftUI

/// The off-peak prompt card on Money. Money reads the off-peak answer and shows the editor: with no card this view is empty, and an empty view's
/// own task and sheet never run (as `PlanNoticeView`), so a card that read for itself could never appear.
struct OffpeakPromptView: View {
    @Environment(AppState.self) private var state
    @AppStorage(OffpeakPromptLogic.dismissedKey) private var dismissed = false
    let schedule: OffpeakSchedule?
    let onSet: () -> Void

    var body: some View {
        Group {
            if OffpeakPromptLogic.shows(schedule, dismissed: dismissed, demo: state.isDemo) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(OffpeakPromptLogic.title).themeText(.value, color: Theme.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text(OffpeakPromptLogic.body).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 12) {
                        Button(OffpeakPromptLogic.setButton) { onSet() }.buttonStyle(ThemeButtonStyle())
                        Button(OffpeakPromptLogic.laterButton) { dismissed = true }.buttonStyle(ThemeSecondaryButtonStyle())
                    }
                }
                .padding(4 * Theme.unit)
                .frame(maxWidth: .infinity, alignment: .leading)
                .themeCard(padding: 0)
                .accessibilityElement(children: .contain)
            }
        }
    }
}
