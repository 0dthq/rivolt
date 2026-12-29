import Foundation
import Observation

/// The calls behind "Send to truck", kept apart from `APIClient` so a test can see what is sent.
protocol SendTripSource: Sendable {
    func serviceEnabled() async throws -> ServiceEnabled
    func canSendTrip(vehicleID: String) async throws -> SendTripCheck
    func sendTrip(vehicleID: String, body: SendTripBody) async throws -> SendTripOutcome
}

extension APIClient: SendTripSource {}

/// Whether the button shows, and where each trip's send stands. One press is one request: it is never repeated here, whatever comes back.
@MainActor
@Observable
final class SendTripModel {
    enum Phase: Equatable {
        case ready, asking, sending
        case ended(SendTripOutcome)
    }

    /// The truck this account may send to; nil: no button.
    private(set) var allowedFor: String?
    /// By the trip itself, so an answer never stands under another one, and one is still there after the sheet showed another day.
    private var phases: [TripToSend: Phase] = [:]
    /// The trucks with a send that got no clear answer and none accepted since: said before the next one, whatever trip that is.
    private var unclear: Set<String> = []
    var earlierWasUnclear: Bool { allowedFor.map(unclear.contains) ?? false }
    private var checked: (vehicle: String, at: Date)?
    static let checkEvery: TimeInterval = 5 * 60

    func phase(_ trip: TripToSend) -> Phase { phases[trip] ?? .ready }

    /// Asks whether this account has the feature and may send to the truck, at most every five minutes. A failed read changes nothing.
    func check(vehicleID: String, source: some SendTripSource, now: Date = Date()) async {
        if let checked, checked.vehicle == vehicleID, now.timeIntervalSince(checked.at) < Self.checkEvery { return }
        if allowedFor != vehicleID { allowedFor = nil }
        do {
            var may = false
            do { may = try await source.serviceEnabled().sendToTruck == true } catch APIError.server(404, _, _) {}
            if may { may = try await source.canSendTrip(vehicleID: vehicleID).canSend == true }
            allowedFor = may ? vehicleID : nil
            checked = (vehicleID, now)
        } catch {}
    }

    /// Another trip was opened or planned: no old answer and no open question stands under it. One on its way stays, so it can't go twice.
    func clear() { phases = phases.filter { $0.value == .sending } }

    func ask(_ trip: TripToSend) { if phase(trip) != .sending { phases[trip] = .asking } }
    func cancel(_ trip: TripToSend) { if phase(trip) == .asking { phases[trip] = .ready } }

    /// The person pressed Send. Marked as sending before anything waits, so a second quick press does nothing.
    func send(_ trip: TripToSend, withCharging: Bool, source: some SendTripSource) async {
        guard let vehicleID = allowedFor, phase(trip) == .asking, SendTripLogic.going(trip, withCharging: withCharging).count <= SendTripLogic.maxStops else { return }
        phases[trip] = .sending
        let outcome: SendTripOutcome
        do {
            outcome = try await source.sendTrip(vehicleID: vehicleID, body: SendTripLogic.body(trip, withCharging: withCharging, sendID: SendTripLogic.newSendID()))
        } catch {
            outcome = SendTripLogic.outcome(of: error)
        }
        phases[trip] = .ended(outcome)
        if SendTripLogic.words(outcome).tone == .unsure { unclear.insert(vehicleID) } else if outcome.result == "sent" { unclear.remove(vehicleID) }
    }
}
