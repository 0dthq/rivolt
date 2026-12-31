import Foundation
import Observation

/// The reads behind the road trips list and the whole-trip page, kept apart from `APIClient` so tests can fake them.
protocol RoadTripsSource: Sendable {
    func roadTrips(from: Date, to: Date, timeZone: String, vehicleID: String) async throws -> RoadTripList
}

protocol WholeTripSource: ActivityMapSource {
    func wholeTrip(id: String, timeZone: String) async throws -> WholeTrip
    func tripActivity(since: Date, until: Date, vehicleID: String) async throws -> ActivityResponse
    func renameTrip(id: String, name: String) async throws -> String
}

extension APIClient: RoadTripsSource, WholeTripSource {}

/// The period's road trips above the Activity list. When they can't be read nothing shows: the list below has the same drives.
@MainActor
@Observable
final class RoadTripsModel {
    private(set) var list: RoadTripList?
    /// The period was longer than a year, so these are from its last one.
    private(set) var cut = false
    /// The last read failed and there is nothing to show for this period.
    private(set) var failed = false
    private var key: String?
    /// What `list` and `failed` are about; a period just picked is not read yet.
    private var about: String?
    private var readAt = Date.distantPast

    private static func key(_ vehicleID: String?, _ period: Period) -> String { "\(vehicleID ?? "")|\(period.key)" }

    /// What it holds is about this truck and period, not about the one shown before.
    func isAbout(vehicleID: String?, period: Period) -> Bool { about == Self.key(vehicleID, period) }

    /// There is no truck to ask for: the account has none, so it has no trips, or the trucks couldn't be read (`error`).
    func noVehicle(period: Period, error: Error? = nil) {
        if let error, WholeTripModel.cancelled(error) { return }
        (key, about, cut) = (nil, Self.key(nil, period), false)
        (list, failed) = (error == nil ? RoadTripList(currency: "USD", trips: []) : nil, error != nil)
    }

    func load(source: some RoadTripsSource, vehicleID: String, period: Period, force: Bool = false, now: Date = .now, calendar: Calendar = .current) async {
        let k = Self.key(vehicleID, period)
        // Read again when it is as old as the list below may get.
        if k == key, !force, now.timeIntervalSince(readAt) < ActivityModel.lifetime { return }
        if k != about { list = nil }
        (key, about, failed) = (k, k, false)
        let (since, until) = period.range(calendar: calendar)
        let r = WholeTripLogic.range(since, until, now: now)
        do {
            let fresh = try await source.roadTrips(from: WholeTripLogic.asked(r), to: r.to, timeZone: calendar.timeZone.identifier, vehicleID: vehicleID)
            guard key == k else { return }
            (list, cut, readAt) = (WholeTripLogic.endedIn(fresh, since: since), r.cut, now)
        } catch {
            // What is shown for the same period stays; the next time the list appears it asks again.
            guard key == k else { return }
            (key, failed) = (nil, list == nil && !WholeTripModel.cancelled(error))
        }
    }
}

/// One road trip: the trip itself, then its drives and charges for the rows and their routes for the map. The totals never wait for those.
@MainActor
@Observable
final class WholeTripModel {
    enum Failure: Equatable { case missing, limit(ProLimit), other }
    enum Phase: Equatable { case loading, failed(Failure), loaded(WholeTrip) }

    private(set) var phase = Phase.loading
    /// By id; nil until they are read.
    private(set) var drives: [String: ActivityDrive]?
    private(set) var charges: [String: ActivityCharge]?
    private(set) var rowsFailed = false
    /// The routes in the order driven and where it charged; nil until they are read.
    private(set) var routes: [ActivityMapModel.Drive]?
    private(set) var stops: [MapCharge] = []
    private(set) var mapFailed = false

    var trip: WholeTrip? { if case .loaded(let t) = phase { return t } else { return nil } }

    func load(source: some WholeTripSource, id: String, calendar: Calendar = .current, retryAfter: Duration = .seconds(3)) async {
        if trip == nil { phase = .loading }
        do {
            phase = .loaded(try await source.wholeTrip(id: id, timeZone: calendar.timeZone.identifier))
        } catch {
            if Self.cancelled(error) { return }
            // A read again that fails keeps the trip on screen.
            if trip == nil { phase = .failed(Self.failure(error)) }
            return
        }
        guard let t = trip?.trip else { return }
        async let rows: Void = loadRows(source: source, trip: t, retryAfter: retryAfter)
        async let map: Void = loadMap(source: source, retryAfter: retryAfter)
        _ = await (rows, map)
    }

    /// Saves the name and shows what the server kept.
    func rename(source: some WholeTripSource, to name: String) async throws {
        guard var t = trip else { return }
        let saved = try await source.renameTrip(id: t.trip.tripId, name: name)
        t.trip.name = saved.isEmpty ? nil : saved
        phase = .loaded(t)
    }

    private func loadRows(source: some WholeTripSource, trip: RoadTrip, retryAfter: Duration) async {
        do {
            // The last drive or charge may start in the very second the trip ends at.
            let r = try await Self.patiently(retryAfter) {
                try await source.tripActivity(since: trip.startedAt, until: trip.endedAt.addingTimeInterval(1), vehicleID: trip.vehicleId)
            }
            drives = Dictionary(r.drives.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            charges = Dictionary(r.charges.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            rowsFailed = false
        } catch {
            if !Self.cancelled(error) { rowsFailed = drives == nil }
        }
    }

    private func loadMap(source: some WholeTripSource, retryAfter: Duration) async {
        guard routes == nil, let t = trip else { return }
        do {
            let (allDrives, allCharges) = try await Self.patiently(retryAfter) {
                async let ds = source.mapDrives(vehicleID: t.trip.vehicleId)
                async let cs = source.mapCharges(vehicleID: t.trip.vehicleId)
                return try await (ds, cs)
            }
            (routes, stops) = Self.map(t, drives: allDrives, charges: allCharges)
            mapFailed = false
        } catch {
            if !Self.cancelled(error) { mapFailed = true }
        }
    }

    /// The trip's own lines, each with the way it went, and its charges that have a place.
    static func map(_ t: WholeTrip, drives: [MapDrive], charges: [MapCharge]) -> ([ActivityMapModel.Drive], [MapCharge]) {
        let mine = Set(t.trip.driveIds), plugged = Set(t.trip.chargeIds)
        let lines = drives.filter { mine.contains($0.id) }.sorted { $0.startedAt < $1.startedAt }.compactMap { d -> ActivityMapModel.Drive? in
            let pts = ActivityMapModel.simplify(d.points, tolerance: ActivityMapModel.tolerance)
            return pts.count >= 2 ? .init(id: d.id, startedAt: d.startedAt, points: pts, way: t.directions[d.id].flatMap(TripWay.init) ?? .local, unnamed: t.directions[d.id] == nil) : nil
        }
        return (lines, charges.filter { plugged.contains($0.id) && $0.hasFix })
    }

    static func failure(_ error: Error) -> Failure {
        if let limit = ProLimit.of(error) { return .limit(limit) }
        if case APIError.server(404, _, _) = error { return .missing }
        return .other
    }

    fileprivate static func cancelled(_ error: Error) -> Bool {
        Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
    }

    /// One more try a moment later for a dropped connection, a busy server or a server error; a refusal or an unreadable answer is final.
    private static func patiently<T: Sendable>(_ wait: Duration, _ read: @Sendable () async throws -> T) async throws -> T {
        do { return try await read() } catch {
            switch error {
            case APIError.transport: break
            case APIError.server(let status, _, _) where status == 429 || status >= 500: break
            default: throw error
            }
            try await Task.sleep(for: wait)
            return try await read()
        }
    }
}
