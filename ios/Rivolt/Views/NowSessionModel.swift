import Foundation
import Observation

/// The truck's own figures for the charge in progress. A failed or cancelled read (no signal, the app leaving the front) keeps the last ones, so the
/// card never swaps them for our estimates; they go when the charge ends, another one begins or another truck is shown. The power is the exception:
/// it is a figure of this moment, so after such a read it is left to the truck's state.
@MainActor
@Observable
final class NowSessionModel {
    var value: LiveSession? {
        guard !answered, var old = kept else { return kept }
        old.powerKw = 0  // 0 reads as "no figure": the card takes the truck's
        return old
    }
    private var kept: LiveSession?
    private var answered = true
    /// Whose figures they are. The start is nil until the server names it, which does not make it another charge.
    private var vehicleID: String?
    private var startedAt: Date?

    func load(vehicleID id: String, startedAt start: Date?, read: @MainActor () async throws -> LiveSession?) async {
        if vehicleID != id || (startedAt != nil && start != nil && startedAt != start) { clear() }
        vehicleID = id
        startedAt = start ?? startedAt
        do {
            let answer = try await read()
            if vehicleID == id { (kept, answered) = (answer, true) }  // nil is an answer too: the server has none
        } catch {
            if vehicleID == id { answered = false }
        }
    }

    func clear() { kept = nil; answered = true; vehicleID = nil; startedAt = nil }
}
