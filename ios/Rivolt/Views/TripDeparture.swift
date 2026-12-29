import Foundation

/// When a trip leaves and whose clock that is read on: the clock where the trip starts, once its zone is known, else the phone's.
struct TripDeparture: Equatable {
    /// The moment.
    var at: Date
    /// The zone at the start; nil while it isn't known.
    var zone: TimeZone?
    /// The person set the clock reading ("8:00 AM"), so it stays when the zone gets known. Otherwise (an hour from now) the moment stays.
    var picked = false

    private static func calendar(_ zone: TimeZone) -> Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        return c
    }

    /// What the clock in `zone` shows at `at`, as a date-time field has it: "2027-01-20T08:00".
    static func wall(_ at: Date, in zone: TimeZone) -> String {
        let p = calendar(zone).dateComponents([.year, .month, .day, .hour, .minute], from: at)
        return String(format: "%04d-%02d-%02dT%02d:%02d", p.year ?? 0, p.month ?? 0, p.day ?? 0, p.hour ?? 0, p.minute ?? 0)
    }

    /// The moment the clock in `zone` shows `wall`; nil when it is not a time. The server's rule (ClockTime in internal/tripmultiday/plan.go):
    /// a time the clocks skip is the hour after, a time they show twice is the first.
    static func moment(_ wall: String, in zone: TimeZone) -> Date? {
        let n = wall.split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
        let utc = calendar(.gmt)
        guard n.count == 5, let read = utc.date(from: DateComponents(year: n[0], month: n[1], day: n[2], hour: n[3], minute: n[4])),
              Self.wall(read, in: .gmt) == wall else { return nil }
        func by(_ near: TimeInterval) -> Date { read.addingTimeInterval(-Double(zone.secondsFromGMT(for: read.addingTimeInterval(near)))) }
        let before = by(-86_400), after = by(86_400)
        return Self.wall(before, in: zone) != wall && Self.wall(after, in: zone) == wall ? after : before
    }

    /// The same departure once the start's zone is `new`. A picked time keeps what the clock shows, unless that has passed there: then it keeps
    /// the moment, and the clock shows it as the start's.
    func on(_ new: TimeZone?, phone: TimeZone = .current, now: Date = Date()) -> TripDeparture {
        var out = self
        out.zone = new
        guard picked, let kept = Self.moment(Self.wall(at, in: zone ?? phone), in: new ?? phone), kept >= now else { return out }
        out.at = kept
        return out
    }

    /// The clock reading for the server, which reads it at the start. While the zone isn't known only a picked time has one, as the person set it
    /// ("8:00" stays 8:00 there); an hour from now is a moment. Nil also in the hour the clocks show a second time, which a reading can't name.
    var local: String? {
        guard let zone = zone ?? (picked ? .current : nil) else { return nil }
        let wall = Self.wall(at, in: zone)
        guard let read = Self.moment(wall, in: zone), abs(read.timeIntervalSince(at)) < 60 else { return nil }
        return wall
    }

    /// "start's time (MST)", only when the clock at the start shows another time than the phone's.
    func clockNote(phone: TimeZone = .current) -> String? {
        guard let zone, zone.secondsFromGMT(for: at) != phone.secondsFromGMT(for: at) else { return nil }
        return "start's time (\(zone.abbreviation(for: at) ?? zone.identifier))"
    }
}
