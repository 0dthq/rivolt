import Foundation
import Observation

/// The calls behind "Send to truck", kept apart from `APIClient` so a test can see what is sent.
protocol SendTripSource: Sendable {
    func serviceEnabled() async throws -> ServiceEnabled
    func canSendTrip(vehicleID: String) async throws -> SendTripCheck
    func sendTrip(vehicleID: String, body: SendTripBody) async throws -> SendTripOutcome
    func plannerPrefs() async throws -> PlannerPrefs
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
    /// The account's setting: whether it has a Tesla adapter.
    private(set) var hasAdapter: Bool?
    /// By the trip itself, so an answer never stands under another one, and one is still there after the sheet showed another day.
    private var phases: [TripToSend: Phase] = [:]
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
            if may, let prefs = try? await source.plannerPrefs() { hasAdapter = prefs.hasAdapter }
            allowedFor = may ? vehicleID : nil
            checked = (vehicleID, now)
        } catch {}
    }

    func ask(_ trip: TripToSend) { if phase(trip) != .sending { phases[trip] = .asking } }
    func cancel(_ trip: TripToSend) { if phase(trip) == .asking { phases[trip] = .ready } }

    /// The person pressed Send. Marked as sending before anything waits, so a second quick press does nothing.
    func send(_ trip: TripToSend, withCharging: Bool, source: some SendTripSource) async {
        guard let vehicleID = allowedFor, phase(trip) == .asking, SendTripLogic.going(trip, withCharging: withCharging).count <= SendTripLogic.maxStops else { return }
        phases[trip] = .sending
        do {
            phases[trip] = .ended(try await source.sendTrip(vehicleID: vehicleID, body: SendTripLogic.body(trip, withCharging: withCharging, sendID: SendTripLogic.newSendID())))
        } catch {
            phases[trip] = .ended(SendTripLogic.outcome(of: error))
        }
    }
}
