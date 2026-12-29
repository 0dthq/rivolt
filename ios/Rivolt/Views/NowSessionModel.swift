import Foundation
import Observation

/// The truck's own figures for the charge in progress. A failed or cancelled read (no signal, the app leaving the front) keeps the last ones, so the
/// card never swaps them for our estimates; they go when the charge ends, another one begins or another truck is shown.
@MainActor
@Observable
final class NowSessionModel {
    private(set) var value: LiveSession?
    /// Whose figures they are. The start is nil until the server names it, which does not make it another charge.
    private var vehicleID: String?
    private var startedAt: Date?

    func load(vehicleID id: String, startedAt start: Date?, read: @MainActor () async throws -> LiveSession?) async {
        if vehicleID != id || (startedAt != nil && start != nil && startedAt != start) { clear() }
        vehicleID = id
        startedAt = start ?? startedAt
        do {
            let answer = try await read()
            if vehicleID == id { value = answer }  // nil is an answer too: the server has none
        } catch {}
    }

    func clear() { value = nil; vehicleID = nil; startedAt = nil }
}
