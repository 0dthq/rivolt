import Foundation

/// When the drive page says "Limited GPS data" under its map: the web's condition (DriveDetailPage).
enum LimitedGPS {
    /// The share of the route filled in from which the note shows (the web's FILLED_NOTE_SHARE).
    static let filledNoteShare = 0.05
    /// More than this share of old fixes flags the drive.
    static let staleFixShare = 0.3

    /// The times the sample checks cover: the whole trip, not only the first leg of a round trip.
    static func span(drive: DriveRoute, legs: [DriveDetailModel.Leg]) -> (from: Date, to: Date)? {
        let first = legs.first.map { $0.route.startedAt ?? $0.leg.startedAt } ?? drive.startedAt
        let last = legs.last.map { $0.route.endedAt ?? $0.leg.endedAt } ?? drive.endedAt
        guard let from = first, let to = last else { return nil }
        return (from, to)
    }

    static func shows(samples: [DriveSample], from: Date, to: Date, filledShare: Double, thresholds: MapsConfig.GPSThresholds) -> Bool {
        if filledShare >= filledNoteShare { return true }
        // The drive's samples as the web takes them: up to a minute past the end, stopping at the first parked one there.
        var drive: [DriveSample] = []
        for s in samples.sorted(by: { $0.at < $1.at }) where s.at >= from && s.at <= to.addingTimeInterval(60) {
            drive.append(s)
            if s.at > to && s.shiftState == "P" { break }
        }
        if drive.isEmpty { return false }
        if Double(drive.count { $0.locationFixAt == nil }) / Double(drive.count) > thresholds.missingPct { return true }
        let ages = drive.compactMap { s in s.locationFixAt.map { s.at.timeIntervalSince($0) } }
        if !ages.isEmpty, Double(ages.count { $0 > thresholds.staleSec }) / Double(ages.count) > staleFixShare { return true }
        // Jumps: over half a mile at more than 150 mph, as often as the threshold (one stray position doesn't flag a drive).
        var jumps = 0
        for (a, b) in zip(drive, drive.dropFirst()) where (a.lat != 0 || a.lon != 0) && (b.lat != 0 || b.lon != 0) {
            let miles = hypot((b.lat - a.lat) * 69, (b.lon - a.lon) * 69 * cos((a.lat + b.lat) / 2 * .pi / 180))
            if miles > 0.5 && miles / (b.at.timeIntervalSince(a.at) / 3600) > 150 {
                jumps += 1
                if jumps >= thresholds.jumpCount { return true }
            }
        }
        return false
    }
}
