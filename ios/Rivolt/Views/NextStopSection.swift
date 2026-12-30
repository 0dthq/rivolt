import SwiftUI

struct NextStopSwitch: Codable, Equatable {
    var on: Bool
    /// The charge stops in the saved plan: none, and there is nothing to switch on.
    var stops: Int
}

struct NextStopSwitchBody: Encodable { let on: Bool }

/// "Enough to drive on" for one saved trip. Off unless turned on here; absent where the plan has no charge stop and on a
/// server without it.
struct NextStopSection: View {
    @Environment(AppState.self) private var state
    let saved: SavedTrip
    @State private var value: NextStopSwitch?
    @State private var failed = false

    var body: some View {
        // Not a Group: an empty one has no view for .task to run on, and this starts empty.
        VStack(spacing: 0) {
            if let value, value.stops > 0 {
                ThemeSection(title: "At charge stops") {
                    Toggle(isOn: Binding(get: { value.on }, set: { set($0) })) {
                        VStack(alignment: .leading, spacing: Theme.unit / 2) {
                            Text("Tell me when I can drive on").themeText(.value, color: Theme.textPrimary)
                            Text("A notification at a charge stop of this trip, once the battery has what the plan needs.\(NotificationManager.shared.isOn ? "" : " Needs notifications on.")").themeText(.caption)
                        }
                    }
                    .tint(Theme.accentFill)
                    if failed { Text("Couldn't save that. Try again.").themeText(.caption, color: Theme.critical) }
                }
            }
        }
        .task(id: saved.id) { value = try? await state.client.nextStopSwitch(savedID: saved.id) }
    }

    private func set(_ on: Bool) {
        failed = false
        value?.on = on
        Task {
            do { value = try await state.client.setNextStopSwitch(savedID: saved.id, on: on) }
            catch {
                value?.on = !on
                failed = true
            }
        }
    }
}
