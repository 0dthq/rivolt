import Foundation
import Observation

/// The saved-trip calls, kept apart from `APIClient` so a test can see what is sent.
protocol SavedTripSource: Sendable {
    func savedTrips() async throws -> [SavedTrip]
    func saveTrip(_ body: SavedTripBody) async throws -> SavedTrip
    func updateSavedTrip(id: String, _ body: SavedTripBody) async throws -> SavedTrip
    func deleteSavedTrip(id: String) async throws
}

extension APIClient: SavedTripSource {}

/// The person's saved trips: the list, saving the trip on screen as a new one or over the one it was opened from, and deleting
/// one. Which saved trip is on screen is the screen's to say (`TripPlanModel.shown`). Nothing is retried on its own.
@MainActor
@Observable
final class SavedTripsModel {
    enum Phase: Equatable {
        case idle
        case loading
        case loaded
        case failed(String)
    }

    enum SaveState: Equatable {
        case idle
        case saving
        case saved(String)
        case failed(String)
    }

    private(set) var trips: [SavedTrip] = []
    private(set) var phase = Phase.idle
    private(set) var saveState = SaveState.idle
    /// The trip being deleted right now, and what went wrong with the last one.
    private(set) var deleting: String?
    private(set) var deleteError: String?

    func load(source: some SavedTripSource) async {
        guard phase != .loading else { return }
        phase = .loading
        do {
            trips = try await source.savedTrips()
            phase = .loaded
        } catch {
            if Task.isCancelled { phase = .idle; return }
            phase = .failed(SavedTripLogic.failure(error))
        }
    }

    /// The trip a tapped notification names. One saved since the list was read isn't in it, so the list is read again, once.
    func trip(_ id: String, source: some SavedTripSource) async -> SavedTrip? {
        if let t = trips.first(where: { $0.id == id }) { return t }
        // A read already under way answers first: `load` doesn't start a second one.
        while phase == .loading && !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
        if let t = trips.first(where: { $0.id == id }) { return t }
        await load(source: source)
        return trips.first { $0.id == id }
    }

    /// What a tapped recap came to. `superseded`: a later tap took over while this one was reading, and the route is that one's.
    enum Tapped: Equatable {
        case opened
        case problem(String)
        case superseded
    }

    func openNotified(_ id: String, on screen: TripPlanModel, source: some SavedTripSource) async -> Tapped {
        let found = await trip(id, source: source)
        if Task.isCancelled { return .superseded }
        if let found {
            return open(found, on: screen) ? .opened : .problem("“\(found.name)” can't be opened in the app. Plan it again to save it in a form that can.")
        }
        if case .failed = phase { return .problem("Couldn't load that trip. Check your connection and tap the notification again.") }
        return .problem("That trip isn't in your saved trips any more.")
    }

    /// Puts a saved trip on `screen`; false when it can't be shown.
    func open(_ trip: SavedTrip, on screen: TripPlanModel) -> Bool {
        guard let r = SavedTripLogic.restore(trip) else { return false }
        screen.open(r, saved: trip)
        if saveState != .saving { saveState = .idle }
        return true
    }

    /// One already gone counts as deleted. The plan on screen stays, as one that isn't saved.
    func delete(_ trip: SavedTrip, on screen: TripPlanModel, source: some SavedTripSource) async {
        guard deleting == nil else { return }
        deleting = trip.id
        deleteError = nil
        defer { deleting = nil }
        do {
            try await source.deleteSavedTrip(id: trip.id)
        } catch APIError.server(404, _, _) {
        } catch {
            deleteError = SavedTripLogic.deleteFailure(error)
            return
        }
        trips.removeAll { $0.id == trip.id }
        if screen.shown.saved?.id == trip.id {
            screen.deletedSaved(trip.id)
            if saveState != .saving { saveState = .idle }
        }
    }

    /// Saves the trip on `screen` as a new one under `name`. A plan the form has moved on from is not saved: it is planned again first.
    func saveNew(name: String, on screen: TripPlanModel, source: some SavedTripSource) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        await send(screen.shown, name: trimmed, on: screen) { try await source.saveTrip($0) }
    }

    /// Writes `trip` over the saved trip it is. `trip` is what the person was asked about: if anything else is on screen by now, nothing is sent.
    func update(_ trip: ShownTrip, on screen: TripPlanModel, source: some SavedTripSource) async {
        guard let saved = trip.saved, saved.readOnly != true else { return }
        await send(trip, name: saved.name, updating: true, on: screen) { try await source.updateSavedTrip(id: saved.id, $0) }
    }

    private func send(_ trip: ShownTrip, name: String, updating: Bool = false, on screen: TripPlanModel, _ call: (SavedTripBody) async throws -> SavedTrip) async {
        guard saveState != .saving, trip == screen.shown, screen.upToDate, let inputs = trip.savedInputs else { return }
        saveState = .saving
        var body = SavedTripBody(name: name, inputs: inputs, plan: trip.savedPlan)
        // The advice stays with the plan it was written about.
        if let saved = trip.saved, saved.plan == body.plan, saved.advice != .null { body.advice = saved.advice }
        do {
            let saved = try await call(body)
            screen.saved(saved, for: trip)
            if let i = trips.firstIndex(where: { $0.id == saved.id }) { trips[i] = saved } else { trips.insert(saved, at: 0) }
            saveState = .saved(saved.name)
        } catch {
            if Task.isCancelled { saveState = .idle; return }
            saveState = .failed((trip.id == screen.shown.id ? "" : "“\(name)” wasn't saved. ") + SavedTripLogic.failure(error))
            // Deleted somewhere else: what is on screen is a trip that isn't saved, to save as a new one.
            if updating, case APIError.server(404, _, _) = error, let gone = trip.saved?.id {
                trips.removeAll { $0.id == gone }
                screen.deletedSaved(gone)
            }
        }
    }
}
