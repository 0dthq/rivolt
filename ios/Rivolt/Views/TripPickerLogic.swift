import Foundation

/// The rules and words of the own road trip screen (design key own_trips), the web's (web/src/lib/tripPicker.ts): once the days are chosen everything
/// in them is ticked until it is unticked. Before that nothing is.
enum TripPickerLogic {
    static let maxDays = 366
    static let maxActivities = 500
    /// How far back from the latest drive the list goes before any days are chosen.
    static let recentDays = 14

    /// What a trip being changed already holds, and the days it was picked from.
    struct Before: Equatable {
        let tripID: String
        let first: String
        let last: String
        let keys: Set<String>
    }

    static func before(_ t: WholeTrip, calendar: Calendar) -> Before {
        Before(tripID: t.trip.tripId,
               first: t.days.first?.date ?? ymd(t.trip.startedAt, calendar: calendar),
               last: t.days.last?.date ?? ymd(t.trip.endedAt, calendar: calendar),
               keys: Set(t.trip.driveIds.map { "drive:\($0)" } + t.trip.chargeIds.map { "charge:\($0)" }))
    }

    /// An activity another own trip has can't be picked here.
    static func takenBy(_ a: TripActivity, before: Before?) -> OwnTripRef? {
        guard let trip = a.trip, trip.tripId != before?.tripID else { return nil }
        return trip
    }

    /// `touched` holds what the person ticked or unticked. The rest is ticked (`rest`: false before any days are chosen), except what a trip being
    /// changed had left out on its own days.
    static func isPicked(_ a: TripActivity, touched: [String: Bool], before: Before?, rest: Bool) -> Bool {
        if takenBy(a, before: before) != nil { return false }
        if let t = touched[a.key] { return t }
        if let before, a.date >= before.first, a.date <= before.last {
            return before.keys.contains(a.key) || a.trip?.tripId == before.tripID // its own page can be older than this list
        }
        return rest
    }

    struct Row: Equatable, Identifiable {
        var activities: [TripActivity]
        var id: String { activities[0].key }
    }

    struct Day: Equatable, Identifiable {
        let date: String
        var rows: [Row]
        var id: String { date }
        var activities: [TripActivity] { rows.flatMap(\.activities) }
    }

    /// One row per activity by day, except failed plug-ins that follow each other in one place: those are one row.
    static func days(_ list: [TripActivity]) -> [Day] {
        var out: [Day] = []
        for a in list {
            if out.last?.date != a.date { out.append(Day(date: a.date, rows: [])) }
            let d = out.count - 1
            if a.isFailed, let prev = out[d].rows.last?.activities[0], prev.isFailed, prev.trip?.tripId == a.trip?.tripId, prev.name == a.name {
                out[d].rows[out[d].rows.count - 1].activities.append(a)
            } else {
                out[d].rows.append(Row(activities: [a]))
            }
        }
        return out
    }

    // MARK: Words

    static let deletedElsewhere = "This trip was deleted. Start a new one from Activity."

    /// "Drive to the Pine Hollow area", "Drive home", "Fast charge, Example Charging Midway", "2 failed plug-ins, ...".
    static func label(_ r: Row) -> String {
        let a = r.activities[0]
        let name = a.name.flatMap { $0.isEmpty ? nil : $0 }
        if a.kind == .drive {
            if a.place == "home" { return "Drive home" }
            return name.map { "Drive to \($0.hasSuffix(" area") ? "the \($0)" : $0)" } ?? "Drive"
        }
        let what: String
        if a.isFailed {
            what = count(r.activities.count, "failed plug-in")
        } else {
            switch a.place {
            case "fast": what = "Fast charge"
            case "home": what = "Home charge"
            case "away": what = "Away charge"
            default: what = "Charge"
            }
        }
        return name.map { "\(what), \($0)" } ?? what
    }

    /// "9:12 AM, 2 h 5 min"; a failed plug-in has no length worth telling.
    static func time(_ r: Row, calendar: Calendar) -> String {
        let a = r.activities[0]
        let at = ActivityLogic.timeOfDay(a.startedAt, calendar: calendar)
        return a.isFailed ? at : "\(at), \(WholeTripLogic.minutes(a.endedAt.timeIntervalSince(a.startedAt) / 60))"
    }

    static func amount(_ r: Row, metric: Bool) -> String? {
        let a = r.activities[0]
        if a.kind == .drive { return WholeTripLogic.distance(a.miles ?? 0, metric: metric) }
        guard !a.isFailed, let kwh = a.kwhAdded, kwh > 0 else { return nil }
        return "\(Int(kwh.rounded())) kWh"
    }

    /// "4 drives, 1 charge, 2 failed plug-ins": plug-ins that added nothing aren't counted as charges.
    static func pickedText(_ picked: [TripActivity]) -> String {
        let drives = picked.filter { $0.kind == .drive }.count
        let failed = picked.filter { $0.kind == .charge && $0.isFailed }.count
        var out = [count(drives, "drive"), count(picked.count - drives - failed, "charge")]
        if failed > 0 { out.append(count(failed, "failed plug-in")) }
        return out.joined(separator: ", ")
    }

    static func name(_ r: OwnTripRef, calendar: Calendar) -> String {
        if let n = r.name, !n.isEmpty { return n }
        guard let a = r.startedAt, let b = r.endedAt else { return "an earlier trip" }
        return WholeTripLogic.dates(a, b, calendar: calendar)
    }

    /// Why a row can't be ticked. Only a trip from before the history the plan shows comes without a name and dates.
    static func inTrip(_ r: OwnTripRef, calendar: Calendar) -> String {
        if (r.name ?? "").isEmpty, r.startedAt == nil || r.endedAt == nil { return "In an earlier trip" }
        return "In your trip \(name(r, calendar: calendar))"
    }

    static func count(_ n: Int, _ one: String) -> String { "\(n) \(n == 1 ? one : one + "s")" }

    /// "2 drives and 1 charge of this trip are no longer in your history, so the figures leave them out."; nil when nothing is gone.
    static func missing(_ own: WholeTrip.Own?) -> String? {
        guard let own, own.missingDrives + own.missingCharges > 0 else { return nil }
        let gone = [own.missingDrives > 0 ? count(own.missingDrives, "drive") : nil, own.missingCharges > 0 ? count(own.missingCharges, "charge") : nil]
            .compactMap { $0 }.joined(separator: " and ")
        let one = own.missingDrives + own.missingCharges == 1
        return "\(gone) of this trip \(one ? "is" : "are") no longer in your history, so the figures leave \(one ? "it" : "them") out."
    }

    static func missingBeforeSaving(_ own: WholeTrip.Own?) -> String? {
        guard let own, own.missingDrives + own.missingCharges > 0 else { return nil }
        let n = own.missingDrives + own.missingCharges
        return n == 1 ? "1 activity of this trip is no longer in your history. Saving takes it out of the trip."
            : "\(n) activities of this trip are no longer in your history. Saving takes them out of the trip."
    }

    // MARK: Days

    static func ymd(_ d: Date, calendar: Calendar) -> String {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = calendar.timeZone
        let p = c.dateComponents([.year, .month, .day], from: d)
        return String(format: "%04d-%02d-%02d", p.year ?? 0, p.month ?? 0, p.day ?? 0)
    }

    /// The start of a YYYY-MM-DD day in the calendar's zone.
    static func date(_ ymd: String, calendar: Calendar) -> Date? {
        let p = ymd.split(separator: "-").compactMap { Int($0) }
        guard p.count == 3 else { return nil }
        var c = Calendar(identifier: .gregorian)
        c.timeZone = calendar.timeZone
        return c.date(from: DateComponents(year: p[0], month: p[1], day: p[2])).map { c.startOfDay(for: $0) }
    }

    /// The days listed before any are chosen: two weeks up to the latest drive, and what came after it.
    static func recent(latest: Date, today: Date, earliest: Date?, calendar: Calendar) -> (first: Date, last: Date) {
        let day = calendar.startOfDay(for: latest)
        let back = calendar.date(byAdding: .day, value: 1 - recentDays, to: day) ?? day
        let on = calendar.date(byAdding: .day, value: recentDays - 1, to: day) ?? day
        return (min(day, max(back, earliest ?? back)), max(day, min(on, calendar.startOfDay(for: today))))
    }

    static func tooLong(_ first: Date, _ last: Date, calendar: Calendar) -> Bool {
        (calendar.dateComponents([.day], from: first, to: last).day ?? 0) + 1 > maxDays
    }

    // MARK: Errors

    enum Problem: Equatable {
        case limit(ProLimit)
        /// Another own trip has some of them, or some are gone: the list is read again.
        case changed(String)
        case other(String)
    }

    /// Why the trip wasn't saved. Never the server's own text.
    static func saveProblem(_ error: Error, editing: Bool) -> Problem {
        if let limit = ProLimit.of(error) { return .limit(limit) }
        if case APIError.server(let status, let message, _) = error {
            if status == 409 { return .changed("Some of these are in another trip now. They are left out now; check the list and save again.") }
            if status == 404, editing { return .other(deletedElsewhere) }
            // A server older than this app refuses the app this write, or has no such route.
            if status == 404 || status == 405 || status == 501 || status == 403 && message != APIError.termsRequiredMessage {
                return .other("This server needs an update before the app can save road trips.")
            }
            if status == 400 {
                return message.contains("trip name") ? .other("This title can't be used. Remove any special characters and save again.")
                    : .changed("Some of these drives or charges have changed. Check the list and save again.")
            }
        }
        return .other("The trip wasn't saved. Try again in a moment.")
    }

    static func deleteProblem(_ error: Error) -> String {
        if case APIError.server(let status, let message, _) = error, status == 405 || status == 501 || status == 403 && message != APIError.termsRequiredMessage {
            return "This server needs an update before the app can delete road trips."
        }
        return "The trip wasn't deleted. Try again in a moment."
    }
}
