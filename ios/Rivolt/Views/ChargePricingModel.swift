import Foundation
import Observation

/// The calls behind the pricing editor, kept apart from `APIClient` so a test can see what is sent.
protocol ChargePricingSource: Sendable {
    func chargePriceRow(id: String) async throws -> ChargePriceRow
    func setChargePricing(id: String, patch: ChargePricingPatch) async throws
    func confirmChargePricing(id: String) async throws -> ChargePriceRow
    func chargingNetworks() async throws -> [ChargingNetwork]
    func monthReceipts(month: String, timeZone: String, vehicleID: String?) async throws -> [LedgerReceipt]
}

extension ChargePricingSource {
    /// A source with no statement has no stop to offer.
    func monthReceipts(month: String, timeZone: String, vehicleID: String?) async throws -> [LedgerReceipt] { [] }
}

/// One charge's price on the phone: read when the charge's screen opens, changed by Save, Free, Clear, a network or Confirm. The price
/// shown after a change is the server's own row read back, never what was typed. A failure is said once, in plain words, and never
/// retried on its own: a refused change leaves the price as it was shown.
@MainActor
@Observable
final class ChargePricingModel {
    enum SaveError: Equatable {
        /// 400: the server's own words about what it didn't accept.
        case invalid(String)
        /// 409 on a change: the charge is still being recorded, so it has no final energy to price.
        case inProgress
        /// 409 on Confirm: there is no estimate to confirm (the person priced it, or nothing matched).
        case nothingToConfirm
        /// 403 or 405: this server doesn't let the app change prices.
        case notAllowed
        /// 404: the server has no such charge.
        case notFound
        /// 403 `terms_required`: the updated Terms have to be accepted first.
        case termsRequired
        /// 429: too many changes in a minute.
        case tooMany
        /// 5xx: the server couldn't save it.
        case serverError
        /// No connection: nothing was sent, or the answer never came.
        case offline
        /// Anything else (a timeout, an answer that couldn't be read): whether it saved is unknown.
        case unknown

        var message: String {
            switch self {
            case .invalid(let m): return "The server didn't accept that: \(m)"
            case .inProgress: return "This charge is still in progress. Price it once it has ended."
            case .nothingToConfirm: return "This one can't be confirmed as is. Pick the network with Change."
            case .notAllowed: return "Your Rivolt server doesn't let the app change prices."
            case .notFound: return "The server doesn't have this charge any more. Go back and open it again."
            case .termsRequired: return "Accept the updated Terms to continue."
            case .tooMany: return "That's a lot of changes in a minute. Wait a little, then try again."
            case .serverError: return "The server couldn't save it. Try again in a moment."
            case .offline: return "You're offline, so nothing was changed. Check your connection and try again."
            case .unknown: return "No answer from the server, so we can't say whether it saved. Check the price shown, then try again."
            }
        }
    }

    enum SaveState: Equatable {
        case idle
        case saving
        /// Saved. `readBack` is false when the change went through but the charge could not be read again, so the price shown may be the old one.
        case saved(readBack: Bool)
        case failed(SaveError)
    }

    private(set) var row: ChargePriceRow?
    private(set) var rowFailed = false
    /// The person's own price book, for the network picker. Empty when it couldn't be read (the picker is then left out; typing a price still works).
    private(set) var networks: [ChargingNetwork] = []
    private(set) var saveState = SaveState.idle

    /// A network just picked, offered for the other sessions of the same stop (one Money row).
    struct StopOffer: Equatable {
        enum Step: Equatable { case ask, saving, done, failed(SaveError) }
        let name: String
        let patch: ChargePricingPatch
        let others: [LedgerSession]
        var step = Step.ask
    }
    private(set) var stopOffer: StopOffer?
    private var stop: (startedAt: Date, vehicleID: String)?

    /// Which charge this is, so its stop can be found in that month's statement.
    func describe(startedAt: Date, vehicleID: String) { stop = (startedAt, vehicleID) }

    init(row: ChargePriceRow? = nil, networks: [ChargingNetwork] = [], save: SaveState = .idle) {
        self.row = row
        self.networks = networks
        self.saveState = save
    }

    var isSaving: Bool { saveState == .saving }

    func clearStatus() { if !isSaving { saveState = .idle } }

    /// The charge's price and the price book, read together. A failed price book is not an error (the picker just isn't offered).
    func load(source: some ChargePricingSource, id: String) async {
        async let r = try? source.chargePriceRow(id: id)
        async let n = try? source.chargingNetworks()
        let (fresh, nets) = await (r, n)
        if Task.isCancelled { return }
        if let fresh { row = fresh; rowFailed = false } else if row == nil { rowFailed = true }
        networks = nets ?? networks
    }

    /// Sends one change, then reads the charge back. `onChanged` is called once the server has it (even when the read back fails), so the
    /// screens that show prices can read them again. Returns whether the server accepted the change.
    @discardableResult
    func apply(_ patch: ChargePricingPatch, source: some ChargePricingSource, id: String, onChanged: (ChargePriceRow?) -> Void = { _ in }) async -> Bool {
        guard !isSaving else { return false }
        saveState = .saving
        do {
            try await source.setChargePricing(id: id, patch: patch)
        } catch {
            saveState = Task.isCancelled ? .idle : .failed(Self.error(error, confirming: false))
            return false
        }
        await finish(source: source, id: id, onChanged: onChanged) { try await source.chargePriceRow(id: id) }
        await offerForStop(patch, source: source, id: id)
        return true
    }

    /// "Confirm" on an auto-detected network: the server answers with the charge as it now is.
    @discardableResult
    func confirm(source: some ChargePricingSource, id: String, onChanged: (ChargePriceRow?) -> Void = { _ in }) async -> Bool {
        guard !isSaving else { return false }
        saveState = .saving
        let answer: ChargePriceRow
        do {
            answer = try await source.confirmChargePricing(id: id)
        } catch {
            saveState = Task.isCancelled ? .idle : .failed(Self.error(error, confirming: true))
            return false
        }
        await finish(source: source, id: id, onChanged: onChanged) { answer }
        return true
    }

    private func offerForStop(_ patch: ChargePricingPatch, source: some ChargePricingSource, id: String) async {
        stopOffer = nil
        guard let stop, patch.networkSlug != nil || patch.network != nil,
              let name = patch.network ?? networks.first(where: { $0.slug == patch.networkSlug })?.name else { return }
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM"
        let receipts = try? await source.monthReceipts(month: f.string(from: stop.startedAt), timeZone: TimeZone.current.identifier, vehicleID: stop.vehicleID)
        guard let receipt = receipts?.first(where: { $0.sessions.contains { $0.chargeId == id } }) else { return }
        // Not billed, not priced by the person, not confirmed.
        let others = receipt.sessions.filter {
            $0.chargeId != id && $0.costSource != "rivian" && $0.costSource != "user" && $0.networkState != "confirmed" && ($0.kwh ?? 0) > 0
        }
        if !others.isEmpty { stopOffer = StopOffer(name: name, patch: patch, others: others) }
    }

    /// The same network for the rest of the stop.
    func useForStop(source: some ChargePricingSource, onChanged: (ChargePriceRow?) -> Void = { _ in }) async {
        guard var offer = stopOffer, offer.step != .saving else { return }
        offer.step = .saving
        stopOffer = offer
        do {
            for other in offer.others {
                var patch = offer.patch
                // By slug the server prices it; by name the total is that session's own energy at the same rate.
                if patch.networkSlug == nil { patch.cost = (patch.pricePerKwh ?? 0) * (other.kwh ?? 0) }
                try await source.setChargePricing(id: other.chargeId, patch: patch)
            }
            offer.step = .done
        } catch {
            offer.step = .failed(Self.error(error, confirming: false))
        }
        stopOffer = offer
        onChanged(nil)
    }

    func declineStop() { stopOffer = nil }

    private func finish(source: some ChargePricingSource, id: String, onChanged: (ChargePriceRow?) -> Void, read: () async throws -> ChargePriceRow) async {
        if let fresh = try? await read() {
            row = fresh
            rowFailed = false
            saveState = .saved(readBack: true)
            onChanged(fresh)
        } else {
            saveState = .saved(readBack: false)
            onChanged(nil)
        }
    }

    nonisolated static func error(_ error: Error, confirming: Bool) -> SaveError {
        switch error {
        case let url as URLError:
            switch url.code {
            case .notConnectedToInternet, .networkConnectionLost, .dataNotAllowed, .internationalRoamingOff: return .offline
            default: return .unknown
            }
        case APIError.transport(let m) where m == APIError.demoReadOnly: return .notAllowed
        case APIError.server(let status, let message, _):
            switch status {
            case 400: return .invalid(message)
            case 403 where message == APIError.termsRequiredMessage: return .termsRequired
            case 403, 405: return .notAllowed
            case 404: return .notFound
            case 409: return confirming ? .nothingToConfirm : .inProgress
            case 429: return .tooMany
            case 500...599: return .serverError
            default: return .unknown
            }
        default: return .unknown
        }
    }
}

extension ActivityCharge {
    /// This charge with the price the server now has for it: what the Cost tile, the Pricing card and the Activity row read.
    func priced(by r: ChargePriceRow) -> ActivityCharge {
        ActivityCharge(id: id, vehicleId: vehicleId, startedAt: startedAt, endedAt: endedAt, energyAddedKwh: energyAddedKwh, startSocPct: startSocPct,
                       endSocPct: endSocPct, maxPowerKw: maxPowerKw, cost: r.cost, currency: r.currency ?? currency,
                       costSourceEffective: r.costSourceEffective, costSourceDerived: r.costSourceDerived,
                       estimatedCost: r.estimatedCost, estimatedCurrency: r.estimatedCurrency, kind: kind, place: place,
                       network: r.network?.isEmpty == false ? r.network : nil, energyEstimated: energyEstimated, networkState: r.networkState)
    }
}
