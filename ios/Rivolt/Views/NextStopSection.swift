import SwiftUI

struct NextStopSwitch: Codable, Equatable {
    var on: Bool
    /// The charge stops in the saved plan: none, and there is nothing to switch on.
    var stops: Int
}

struct NextStopSwitchBody: Encodable { let on: Bool }

/// The switch of one saved trip, as the server last answered.
@MainActor @Observable
final class NextStopModel {
    private(set) var value: NextStopSwitch?
    private(set) var saving = false
    private(set) var failed = false
    private var tripID: String?

    func load(savedID: String, client: APIClient) async {
        if savedID != tripID { (tripID, value, failed) = (savedID, nil, false) }
        // A read that fails after a good one keeps what was there.
        if let answer = try? await client.nextStopSwitch(savedID: savedID), tripID == savedID { value = answer }
    }

    /// One save at a time: two in flight could land in either order and leave the server on the wrong one.
    func set(_ on: Bool, client: APIClient) async {
        guard !saving, let savedID = tripID, value != nil else { return }
        (saving, failed) = (true, false)
        value?.on = on
        defer { saving = false }
        do {
            let answer = try await client.setNextStopSwitch(savedID: savedID, on: on)
            if tripID == savedID { value = answer }
        } catch {
            guard tripID == savedID else { return }
            value?.on = !on
            failed = true
        }
    }
}

/// "Enough to drive on" for one saved trip. Off unless turned on here; absent where the plan has no charge stop and on a
/// server without it.
struct NextStopSection: View {
    @Environment(AppState.self) private var state
    let saved: SavedTrip
    @State var model = NextStopModel()

    private var shown: Bool { (model.value?.stops ?? 0) > 0 }

    var body: some View {
        // Not a Group: an empty one has no view for .task to run on, and this starts empty.
        VStack(spacing: 0) {
            if let value = model.value, shown {
                ThemeSection(title: "At charge stops") {
                    Toggle(isOn: Binding(get: { value.on }, set: { on in Task { await model.set(on, client: state.client) } })) {
                        VStack(alignment: .leading, spacing: Theme.unit / 2) {
                            Text("Tell me when I can drive on").themeText(.value, color: Theme.textPrimary)
                            Text("A notification at a charge stop of this trip, once the battery has what the plan needs.\(state.notifications.isOn ? "" : " Needs notifications on.")").themeText(.caption)
                        }
                    }
                    .tint(Theme.accentFill)
                    .disabled(model.saving)
                    if model.failed { Text("Couldn't save that. Try again.").themeText(.caption, color: Theme.critical) }
                }
            }
        }
        // The gap above it is its own, so that with nothing to show it takes no room (WithNextStop).
        .padding(.top, shown ? 4 * Theme.unit : 0)
        // Asked again after Update: a new plan may have gained or lost its charge stops.
        .task(id: "\(saved.id)|\(saved.updatedAt?.timeIntervalSince1970 ?? 0)") { await model.load(savedID: saved.id, client: state.client) }
    }
}

/// What is above the switch and the switch, as one item of the page: a stack around them would leave a gap for a switch that
/// is not there.
struct WithNextStop<Above: View>: View {
    let saved: SavedTrip?
    @ViewBuilder let above: Above

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            above
            if let saved { NextStopSection(saved: saved) }
        }
    }
}
