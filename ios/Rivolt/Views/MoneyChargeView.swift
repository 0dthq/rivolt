import SwiftUI

/// A charge Money points at: its id, and when it started (the server lists charges by time, so this is how it is found).
struct ChargeRef: Identifiable, Equatable {
    let id: String
    let startedAt: Date
}

/// The one read behind opening a charge from Money, kept apart from `APIClient` so a test can fake it.
protocol ChargeFinding: Sendable {
    func activity(since: Date, until: Date) async throws -> ActivityResponse
}

extension APIClient: ChargeFinding {}

@MainActor
@Observable
final class MoneyChargeModel {
    enum Phase: Equatable {
        case loading
        case loaded(ActivityCharge)
        /// The server answered, and this charge isn't in it (deleted, or folded into another since the list was read).
        case gone
        case failed(String)
    }

    private(set) var phase = Phase.loading

    func load(source: some ChargeFinding, ref: ChargeRef) async {
        phase = .loading
        do {
            // A minute each side: the address carries whole seconds, the start does not have to.
            let found = try await source.activity(since: ref.startedAt.addingTimeInterval(-60), until: ref.startedAt.addingTimeInterval(60))
            phase = found.charges.first { $0.id == ref.id }.map(Phase.loaded) ?? .gone
        } catch {
            if Task.isCancelled { return }
            phase = .failed(UserFacingError.words(error))
        }
    }
}

/// A charge opened from Money, in a sheet over it: the same screen Activity shows, with its price editor.
struct MoneyChargeView: View {
    let ref: ChargeRef
    var calendar: Calendar = .current
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @State private var model = MoneyChargeModel()

    var body: some View {
        NavigationStack {
            switch model.phase {
            case .loaded(let c):
                ActivityDetailView(item: .charge(c), calendar: calendar, backTitle: "Money")
            case .loading:
                page { ProgressView().controlSize(.large) }
            case .gone:
                page { Text("This charge isn't there any more. Pull down on Money to read the month again.").themeText(.value, color: Theme.textSecondary) }
            case .failed(let why):
                page {
                    Text("Couldn't open this charge. \(why)").themeText(.value, color: Theme.textSecondary)
                    Button("Try again") { Task { await model.load(source: state.client, ref: ref) } }.buttonStyle(ThemeSecondaryButtonStyle())
                }
            }
        }
        .task(id: ref.id) { await model.load(source: state.client, ref: ref) }
    }

    private func page<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(spacing: 12) { content() }
            .multilineTextAlignment(.center)
            .padding(4 * Theme.unit)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .themePage()
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.tint(Theme.accent) } }
    }
}
