import Foundation
import WidgetKit

/// What the home-screen and lock-screen widgets show (this month's charging cost
/// and the last charge), and the only data kept between refreshes (in the App
/// Group, so a failed refresh can show the last values with their age). A typed
/// struct of exactly these fields: no VIN, no name, no place names, no coordinates.
struct WidgetSnapshot: Codable, Equatable {
    struct LastCharge: Codable, Equatable {
        /// Nil when the newest charge has no price yet.
        var cost: Double?
        var kwh: Double
        var atHome: Bool
        var fast: Bool
    }

    /// The first day of the month the figures are for.
    var month: Date
    var currency: String
    /// What the month's charging came to: the number Money shows.
    var spend: Double
    /// True when a charge of the month has no price, so `spend` is not the whole of it.
    var unpriced: Bool
    var miles: Double
    var costPerMile: Double?
    /// What the same miles would have cost in gas, less `spend`. Nil when it cannot be said honestly (see `gasSaved`).
    var gasSaved: Double?
    var last: LastCharge?
    var homeSpend: Double
    var fastSpend: Double
    var fetched: Date

    /// Older than this and the widget says when it was read.
    static let staleAfter: TimeInterval = 24 * 3600

    func isStale(at date: Date) -> Bool { date.timeIntervalSince(fetched) > Self.staleAfter }

    /// "Updated 2 days ago".
    func ageText(at date: Date) -> String {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return "Updated \(f.localizedString(for: fetched, relativeTo: date))"
    }

    /// Gas compared only when the whole month is priced, in dollars (the gas price is per US gallon), with both of the user's
    /// settings above zero and at least a dollar in it.
    static func gasSaved(currency: String, spend: Double, unpriced: Bool, miles: Double, gasPrice: Double, mpg: Double) -> Double? {
        guard currency.uppercased() == "USD", !unpriced, spend > 0, miles > 0, gasPrice > 0, mpg > 0 else { return nil }
        let saved = (miles / mpg * gasPrice - spend).rounded()
        return saved >= 1 ? saved : nil
    }

    static func make(month: LedgerWire, gasPrice: Double, mpg: Double, start: Date, clock: Date) -> WidgetSnapshot {
        let spend = month.spend.statementTotal
        // Every kind of charge the total leaves out: no price, waiting for its estimate, or in another currency.
        let unpriced = (month.spend.unpricedSessions ?? 0) + (month.spend.estimatePendingSessions ?? 0)
            + (month.dataQuality?.currencyMismatchExcluded ?? 0) > 0
        // A plug-in that added nothing (under 0.05 kWh, the server's limit) is not a last charge.
        let last = (month.receipts ?? []).filter { $0.kwh >= 0.05 }.max { $0.endedAt < $1.endedAt }.map {
            LastCharge(cost: $0.cost, kwh: $0.kwh, atHome: $0.place == "home", fast: $0.kind == "dcfc")
        }
        return WidgetSnapshot(
            month: start, currency: month.currency, spend: spend, unpriced: unpriced, miles: month.driving.miles,
            costPerMile: month.driving.costPerMile,
            gasSaved: gasSaved(currency: month.currency, spend: spend, unpriced: unpriced, miles: month.driving.miles, gasPrice: gasPrice, mpg: mpg),
            last: last,
            // The split is the server's, counted per charging session, as on the Money tab.
            homeSpend: month.energy?.byPlaceKind?.home.ac.cost ?? 0, fastSpend: month.energy?.byKind.dcfc.cost ?? 0,
            fetched: clock)
    }

    static let sample = WidgetSnapshot(
        month: Date(timeIntervalSince1970: 1_796_126_400 + 43_200), currency: "USD", spend: 71, unpriced: false, miles: 812,
        costPerMile: 0.087, gasSaved: 91, last: LastCharge(cost: 5.34, kwh: 44.5, atHome: true, fast: false),
        homeSpend: 52, fastSpend: 19, fetched: .distantFuture)
}

/// The parts of `GET /api/ledger/monthly` the widgets read.
struct LedgerWire: Decodable {
    struct Spend: Decodable {
        let total: Double
        let billedTotal: Double?
        let estimatedTotal: Double?
        let unpricedSessions: Int?
        let estimatePendingSessions: Int?

        var statementTotal: Double {
            if let b = billedTotal, let e = estimatedTotal { return b + e }
            return total
        }
    }

    struct Driving: Decodable {
        let miles: Double
        let costPerMile: Double?
    }

    struct Energy: Decodable {
        let byKind: LedgerByKind
        let byPlaceKind: LedgerByPlaceKind?
    }

    struct DataQuality: Decodable {
        let currencyMismatchExcluded: Int?
    }

    struct Receipt: Decodable {
        let kind: String
        let place: String
        let endedAt: Date
        let kwh: Double
        let cost: Double?
    }

    let currency: String
    let spend: Spend
    let driving: Driving
    let receipts: [Receipt]?
    let energy: Energy?
    let dataQuality: DataQuality?
}

enum WidgetContent: Equatable {
    case data(WidgetSnapshot)
    /// No usable session: never signed in, signed out, or the server refused the token.
    case signedOut
    /// Signed in but nothing to show yet.
    case unavailable
}

struct NowEntry: TimelineEntry {
    let date: Date
    let content: WidgetContent
    /// The free plan: only the small widget shows its numbers (see `WidgetGate`).
    var proLocked = false
}

/// Which widgets the free plan keeps. The small widget is free on every plan; the medium and the Lock Screen widgets are Rivolt Pro
/// (the same line as `lib/proCopy.ts` and the store listing).
enum WidgetGate {
    static func locks(_ family: WidgetFamily, proLocked: Bool) -> Bool { proLocked && family != .systemSmall }
}

/// Entries and refresh times. The system decides how often a widget really
/// refreshes (a daily budget); these are what the widget asks for.
enum WidgetTimelineBuilder {
    static func entries(_ content: WidgetContent, at now: Date, proLocked: Bool = false) -> [NowEntry] {
        var out = [NowEntry(date: now, content: content, proLocked: proLocked)]
        // A second entry at the moment the figures turn old, so "Updated ..." appears on time without a refresh.
        if case .data(let s) = content, !s.isStale(at: now) {
            let flip = s.fetched.addingTimeInterval(WidgetSnapshot.staleAfter + 1)
            if flip.timeIntervalSince(now) <= 6 * 3600 { out.append(NowEntry(date: flip, content: content, proLocked: proLocked)) }
        }
        return out
    }

    /// The figures move when a charge or a drive ends: hourly is enough.
    static func nextRefresh(at now: Date) -> Date { now.addingTimeInterval(3600) }
}

/// The App Group's small store: which truck and server the widget reads, and
/// the last snapshot. Never the token (that is in the Keychain group). Cleared
/// on sign-out, on a server switch, on account deletion and whenever the server
/// refuses the widget (401 or 403), so a revoked session never keeps showing
/// old numbers.
struct WidgetStore {
    static let groupID = "group.dev.rivolt.app"
    private static let vehicleKey = "widget.vehicle_id"
    private static let serverKey = "widget.server"
    private static let scopedKey = "widget.scoped"
    private static let snapshotKey = "widget.money"
    /// What earlier versions kept (charge level and range); removed when seen.
    private static let oldSnapshotKey = "widget.snapshot"
    private static let proLockedKey = "widget.pro_locked"

    let defaults: UserDefaults

    init(defaults: UserDefaults? = UserDefaults(suiteName: WidgetStore.groupID)) {
        self.defaults = defaults ?? .standard
    }

    var vehicleID: String? {
        defaults.string(forKey: Self.vehicleKey).flatMap { WidgetFetch.validID($0) ? $0 : nil }
    }

    var server: URL? {
        defaults.string(forKey: Self.serverKey).flatMap { try? ServerURL.normalize($0) }
    }

    /// True on an account with more than one truck: the figures are then this truck's, as on the Money tab.
    var scoped: Bool { defaults.bool(forKey: Self.scopedKey) }

    var snapshot: WidgetSnapshot? {
        defaults.data(forKey: Self.snapshotKey).flatMap { try? JSONDecoder().decode(WidgetSnapshot.self, from: $0) }
    }

    /// True when the account is on the free plan: every widget but the small one is Rivolt Pro. Unknown (never written) is false, so a
    /// widget is never locked by a plan the app has not read.
    var proLocked: Bool { defaults.bool(forKey: Self.proLockedKey) }

    func setProLocked(_ locked: Bool) { defaults.set(locked, forKey: Self.proLockedKey) }

    /// The app tells the widget which truck and server the signed-in person is using.
    func setSession(vehicleID: String, server: URL, scoped: Bool) {
        guard WidgetFetch.validID(vehicleID) else { return }
        // A different server or truck must not show the old one's numbers.
        if self.server?.absoluteString != server.absoluteString || self.vehicleID != vehicleID || self.scoped != scoped { defaults.removeObject(forKey: Self.snapshotKey) }
        defaults.removeObject(forKey: Self.oldSnapshotKey)
        defaults.set(vehicleID, forKey: Self.vehicleKey)
        defaults.set(scoped, forKey: Self.scopedKey)
        defaults.set(ServerURL.origin(of: server), forKey: Self.serverKey)
    }

    func save(_ snapshot: WidgetSnapshot) {
        if let data = try? JSONEncoder().encode(snapshot) { defaults.set(data, forKey: Self.snapshotKey) }
    }

    func clear() {
        for k in [Self.vehicleKey, Self.serverKey, Self.scopedKey, Self.snapshotKey, Self.oldSnapshotKey, Self.proLockedKey] { defaults.removeObject(forKey: k) }
    }
}

/// What a fetch result becomes on screen, with the store updated to match.
enum WidgetResolver {
    static func resolve(_ outcome: WidgetFetch.Outcome, store: WidgetStore) -> WidgetContent {
        switch outcome {
        case .snapshot(let s):
            store.save(s)
            return .data(s)
        case .signedOut, .revoked:
            store.clear()
            return .signedOut
        case .failed:
            // Keep what was last known, with its age; never a fresh-looking empty.
            if let last = store.snapshot { return .data(last) }
            return .unavailable
        }
    }
}
