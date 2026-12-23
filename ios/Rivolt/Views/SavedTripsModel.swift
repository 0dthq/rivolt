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
/// one. Nothing is retried on its own.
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
    /// The trip on screen was opened from this one (so "Update" has something to update).
    private(set) var active: SavedTrip?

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

    func opened(_ trip: SavedTrip) {
        active = trip
        saveState = .idle
    }

    func forget() {
        active = nil
        saveState = .idle
    }

    /// One already gone counts as deleted. The plan on screen stays, as one that isn't saved.
    func delete(_ trip: SavedTrip, source: some SavedTripSource) async {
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
        if active?.id == trip.id { forget() }
    }

    /// Saves as a new trip under `name`, or over the active one when `overwrite`.
    func save(source: some SavedTripSource, name: String, inputs: JSONValue, plan: JSONValue?, overwrite: Bool) async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, saveState != .saving else { return }
        saveState = .saving
        let body = SavedTripBody(name: trimmed, inputs: inputs, plan: plan)
        do {
            let saved: SavedTrip
            if overwrite, let active {
                saved = try await source.updateSavedTrip(id: active.id, body)
            } else {
                saved = try await source.saveTrip(body)
            }
            active = saved
            if let i = trips.firstIndex(where: { $0.id == saved.id }) { trips[i] = saved } else { trips.insert(saved, at: 0) }
            saveState = .saved(saved.name)
        } catch {
            if Task.isCancelled { saveState = .idle; return }
            saveState = .failed(SavedTripLogic.failure(error))
        }
    }
}
