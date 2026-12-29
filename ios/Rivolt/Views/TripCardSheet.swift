import SwiftUI

/// Share a whole trip: the receipt sheet with the road-trip card (the web's components/TripCardSheet.tsx). The person picks Private or Full details,
/// or any mix of the parts; the last choice is kept on this phone for the account.
struct TripCardSheet: View {
    let trip: WholeTrip
    let vehicleModel: String
    let cost: WholeTripLogic.Cost
    var calendar: Calendar = .current
    let userID: String?
    @Environment(AppState.self) private var state

    @State private var parts: ShareParts
    @State private var extras: TripCardExtras?
    @State private var failed = false

    init(trip: WholeTrip, vehicleModel: String, cost: WholeTripLogic.Cost, calendar: Calendar = .current, userID: String?) {
        self.trip = trip
        self.vehicleModel = vehicleModel
        self.cost = cost
        self.calendar = calendar
        self.userID = userID
        _parts = State(initialValue: ShareMemory.parts(.trip, userID: userID))
    }

    /// Places and the map come from the server, and only when one of them is wanted.
    private var wanted: Bool { parts.places || parts.map }

    var body: some View {
        // The switches this trip has something to show for.
        let has = ShareParts(name: trip.trip.shownName != nil, places: true, map: true, exact: true, cost: trip.trip.cost > 0 && cost.text != nil)
        let shown = TripCardLogic.shown(parts, has: has, extras: wanted ? extras : nil)
        let waiting = wanted && extras == nil && !failed
        ReceiptShareSheet(model: TripCardLogic.model(trip, vehicle: vehicleModel, metric: NowFormat.usesMetric, parts: shown, extras: extras, cost: cost, calendar: calendar),
                          says: TripCardLogic.says(shown), fileName: TripCardLogic.fileName, previewTitle: "Road trip", waiting: waiting) {
            ShareChoices(parts: parts, has: has, missing: waiting ? nil : ShareParts.missingSays(TripCardLogic.missing(parts, shown: shown), failed: failed)) { p in
                parts = p
                ShareMemory.keep(p, .trip, userID: userID)
            }
        }
        .task(id: wanted) { await load() }
    }

    /// Asked once more when the first read fails; turning the parts off and on asks again.
    private func load() async {
        guard wanted, extras == nil else { return }
        failed = false
        for attempt in 0..<2 {
            if attempt > 0 { try? await Task.sleep(for: .seconds(1)) }
            if Task.isCancelled { return }
            if let got = try? await state.client.tripCard(id: trip.trip.tripId) {
                extras = got
                return
            }
        }
        if !Task.isCancelled { failed = true }
    }
}
