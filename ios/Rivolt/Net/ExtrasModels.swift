import Foundation

/// A milestone the truck reached (`GET /api/milestones`): once each per vehicle, in the server's own words. The
/// `detail` object isn't decoded; the card shows the title and body as given.
struct Milestone: Decodable, Equatable, Identifiable {
    let vehicleId: String
    let key: String
    let kind: String
    let achievedAt: Date
    let title: String
    let body: String

    var id: String { "\(vehicleId):\(key)" }
}

struct MilestonesResponse: Decodable, Equatable {
    let milestones: [Milestone]
}

/// `GET /api/settings/statement-email`: whether the server offers the monthly email and whether it is on.
struct StatementEmailSetting: Decodable, Equatable {
    let enabled: Bool
    let available: Bool
}

/// `PUT /api/settings/statement-email`. The zone decides whose 1st of the month it is.
struct StatementEmailBody: Encodable {
    let enabled: Bool
    let timezone: String
}

/// The plug-in reminder's part of `GET /api/settings/engagement`. The server never sends the reminder until a time zone is stored.
struct PlugReminderSetting: Decodable, Hashable {
    let plugThresholdPct: Int
    /// HH:MM, 24 h, in the stored zone.
    let plugRemindAt: String
    let timezoneStored: Bool
}

/// `PUT /api/settings/engagement`, the fields the app may send. Left out: unchanged.
struct PlugReminderBody: Encodable, Equatable {
    var plugThresholdPct: Int?
    var plugRemindAt: String?
    let timezone: String
}

/// `POST /api/charges/apply-rate`: price the past fast sessions at one network that are still estimated or unpriced at the person's saved rate.
struct ApplyRateBody: Encodable {
    let networkSlug: String
}

struct ApplyRateResult: Decodable, Equatable {
    let priced: Int
    let network: String
}
