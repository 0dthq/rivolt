import Foundation
import Observation

/// The reads and writes behind the own road trip screen, kept apart from `APIClient` so tests can fake them.
protocol TripPickerSource: Sendable {
    func latestDriveStart(vehicleID: String) async throws -> Date?
    func tripActivities(from: String, to: String, timeZone: String, vehicleID: String) async throws -> [TripActivity]
    func createOwnTrip(_ choice: OwnTripChoice) async throws -> String
    func updateOwnTrip(id: String, _ choice: OwnTripChoice) async throws -> String
}

extension APIClient: TripPickerSource {}

/// Makes a road trip from drives and charges the person picks, or changes one. Changing a trip Rivolt found saves the person's own version of it.
@MainActor
@Observable
final class TripPickerModel {
    enum Phase: Equatable { case loading, noDrives, failed(ProLimit?), loaded }

    let trip: WholeTrip?
    let before: TripPickerLogic.Before?
    let vehicleID: String
    let calendar: Calendar
    /// The first day a free account's history shows; nil when it shows everything.
    let earliest: Date?
    let today: Date

    var title: String { didSet { let kept = WholeTripLogic.clipped(title); if kept != title { title = kept } } }
    /// nil until the days to begin with are known.
    private(set) var first: Date?
    private(set) var last: Date?
    /// The person chose the days (a trip being changed has its own): everything in them is ticked. Until then nothing is.
    private(set) var chosen: Bool
    private(set) var phase = Phase.loading
    private(set) var activities: [TripActivity] = []
    private(set) var saving = false
    private(set) var problem: TripPickerLogic.Problem?
    private var touched: [String: Bool] = [:]
    /// The days `activities` are of.
    private var loadedKey: String?

    init(trip: WholeTrip?, vehicleID: String, earliest: Date? = nil, calendar: Calendar = .current, today: Date = .now) {
        self.trip = trip
        self.vehicleID = trip?.trip.vehicleId ?? vehicleID
        self.calendar = calendar
        self.earliest = earliest
        self.today = today
        title = trip?.trip.shownName ?? ""
        chosen = trip != nil
        before = trip.map { TripPickerLogic.before($0, calendar: calendar) }
        first = before.flatMap { TripPickerLogic.date($0.first, calendar: calendar) }
        last = before.flatMap { TripPickerLogic.date($0.last, calendar: calendar) }
    }

    // MARK: What is shown

    var tooLong: Bool { if let first, let last { TripPickerLogic.tooLong(first, last, calendar: calendar) } else { false } }

    /// The days on screen.
    var rangeKey: String { "\(first.map { ymd($0) } ?? "")|\(last.map { ymd($0) } ?? "")" }

    var readFailed: Bool { if case .failed = phase { true } else { false } }

    /// Changes when the person chose other days. Finding the days to begin with doesn't change it: that read goes on.
    var readKey: String { chosen ? rangeKey : "recent" }

    /// Only what can be seen is saved.
    var shown: Bool { phase == .loaded && loadedKey == rangeKey && !tooLong }

    /// By day; before any days are chosen the latest first.
    var days: [TripPickerLogic.Day] {
        let d = TripPickerLogic.days(activities)
        return chosen ? d : d.reversed()
    }

    func isPicked(_ a: TripActivity) -> Bool { TripPickerLogic.isPicked(a, touched: touched, before: before, rest: chosen) }
    func takenBy(_ a: TripActivity) -> OwnTripRef? { TripPickerLogic.takenBy(a, before: before) }

    var picked: [TripActivity] { shown ? activities.filter(isPicked) : [] }
    var tooMany: Bool { picked.count > TripPickerLogic.maxActivities }
    var canSave: Bool { !saving && !tooMany && picked.contains { $0.kind == .drive } }

    /// Closing by a swipe would lose something.
    var hasChanges: Bool {
        if !touched.isEmpty || title != (trip?.trip.shownName ?? "") { return true }
        guard let before else { return chosen }
        return rangeKey != "\(before.first)|\(before.last)"
    }

    // MARK: What the person does

    func set(_ list: [TripActivity], _ on: Bool) {
        for a in list where takenBy(a) == nil {
            // Nothing is ticked before days are chosen, so there an untick takes the tick back rather than leaving it out.
            if !chosen && !on { touched[a.key] = nil } else { touched[a.key] = on }
        }
    }

    func chooseFirst(_ d: Date) {
        let day = calendar.startOfDay(for: d)
        guard day != first else { return }
        first = day
        if let l = last, l < day { last = day }
        chosen = true
    }

    func chooseLast(_ d: Date) {
        let day = calendar.startOfDay(for: d)
        guard day != last else { return }
        last = day
        if let f = first, f > day { first = day }
        chosen = true
    }

    // MARK: Reading

    /// Reads the days on screen; a new trip first finds the days to begin with.
    func load(source: some TripPickerSource) async {
        if first == nil {
            phase = .loading
            do {
                guard let at = try await source.latestDriveStart(vehicleID: vehicleID) else { phase = .noDrives; return }
                (first, last) = TripPickerLogic.recent(latest: at, today: today, earliest: earliest, calendar: calendar)
            } catch {
                if !Self.cancelled(error) { phase = .failed(ProLimit.of(error)) }
                return
            }
        }
        await read(source: source)
    }

    private func read(source: some TripPickerSource) async {
        guard let first, let last, !tooLong else { return }
        let key = rangeKey
        // The days on screen read again keep their list; other days don't show the old one.
        if loadedKey != key { phase = .loading }
        do {
            let list = try await source.tripActivities(from: ymd(first), to: ymd(last), timeZone: calendar.timeZone.identifier, vehicleID: vehicleID)
            guard key == rangeKey else { return }
            (activities, loadedKey, phase) = (list, key, .loaded)
        } catch {
            guard key == rangeKey, !Self.cancelled(error) else { return }
            phase = .failed(ProLimit.of(error))
        }
    }

    // MARK: Saving

    /// Saves what is ticked and answers with the trip's id; nil when it wasn't saved, and `problem` says why.
    func save(source: some TripPickerSource) async -> String? {
        guard canSave else { return nil }
        saving = true
        problem = nil
        defer { saving = false }
        let mine = picked
        let choice = OwnTripChoice(title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                                   driveIds: mine.filter { $0.kind == .drive }.map(\.id), chargeIds: mine.filter { $0.kind == .charge }.map(\.id))
        let own = trip?.own != nil ? trip?.trip.tripId : nil
        do {
            if let own { return try await source.updateOwnTrip(id: own, choice) }
            return try await source.createOwnTrip(choice)
        } catch {
            let p = TripPickerLogic.saveProblem(error, editing: own != nil)
            if case .changed = p { await read(source: source) }
            problem = p
            return nil
        }
    }

    private func ymd(_ d: Date) -> String { TripPickerLogic.ymd(d, calendar: calendar) }

    private static func cancelled(_ error: Error) -> Bool {
        Task.isCancelled || error is CancellationError || (error as? URLError)?.code == .cancelled
    }
}
