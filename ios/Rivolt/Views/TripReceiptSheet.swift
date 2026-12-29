import SwiftUI

/// "Share this trip": a saved trip as a receipt image made on the phone from the server's receipt (areas only, never an address). The person picks
/// what it shows, from Private to Full details; the last choice is kept on this phone for the account. It makes no link and uploads nothing.
struct TripReceiptSheet: View {
    let trip: SavedTrip
    let vehicleModel: String
    /// The account the last choice is kept for.
    let userID: String?
    @Environment(AppState.self) private var state

    @State private var parts: ShareParts
    /// The receipt as the server cut it, kept per answer (exact or rounded figures) so the preview and what is shared show the same cut.
    @State private var receipts: [Bool: TripReceipt] = [:]
    @State private var error: String?
    /// The server cannot make a receipt of this trip: nothing the sheet offers can change that.
    @State private var refused = false

    init(trip: SavedTrip, vehicleModel: String, userID: String?) {
        self.trip = trip
        self.vehicleModel = vehicleModel
        self.userID = userID
        _parts = State(initialValue: ShareMemory.parts(.receipt, userID: userID))
    }

    private var cost: TripCost? { TripReceiptLogic.cost(of: trip) }
    private var name: String { SavedTripLogic.shareableName(trip.name, inputs: trip.inputs) }
    /// The switches this trip has something to show for.
    private var has: ShareParts { ShareParts(name: !name.isEmpty, places: true, map: true, exact: true, cost: TripReceiptLogic.costLine(cost) != nil) }

    var body: some View {
        let receipt = receipts[parts.exact]
        let model = receipt.map { TripReceiptLogic.model($0, name: name, vehicle: vehicleModel, metric: NowFormat.usesMetric, parts: parts, cost: cost) }
        // What is really on the image: the sentence under the choices must not promise or hide anything.
        let shown = ShareParts(name: parts.name && has.name, places: parts.places, map: model?.map != nil, exact: parts.exact, cost: parts.cost && has.cost)
        ReceiptShareSheet(model: model, says: TripReceiptLogic.says(shown, receipt), fileName: TripReceiptLogic.fileName, previewTitle: "Trip receipt",
                          error: error, refused: refused, waiting: receipt == nil) {
            ShareChoices(parts: parts, has: has, missing: ShareParts.missingSays(receipt != nil && parts.map && !shown.map ? "map" : "", failed: false)) { p in
                parts = p
                ShareMemory.keep(p, .receipt, userID: userID)
            }
        }
        .task(id: parts.exact) { await load(exact: parts.exact) }
    }

    /// The route comes with every answer and is drawn only when asked for, so turning the map on needs no second cut.
    private func load(exact: Bool) async {
        error = nil
        guard receipts[exact] == nil else { return }
        do {
            receipts[exact] = try await state.client.tripReceipt(savedID: trip.id, sketch: true, metric: NowFormat.usesMetric, exact: exact)
        } catch {
            if Task.isCancelled { return }
            refused = TripReceiptLogic.isFinal(error)
            self.error = TripReceiptLogic.failure(error)
        }
    }
}
