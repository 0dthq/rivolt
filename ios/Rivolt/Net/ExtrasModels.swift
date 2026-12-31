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

/// `POST /api/charges/apply-rate`: the person's saved rate at one network over their earlier sessions. `token` names what they were
/// shown (the server answers 409 when that changed); the sessions at their own earlier rate are priced only when asked for.
struct ApplyRateBody: Encodable {
    let networkSlug: String
    let token: String
    let includeEarlier: Bool
}

struct ApplyRateResult: Decodable, Equatable {
    let priced: Int
    let network: String
    /// What Undo takes back.
    let batch: String
}

/// One kind of session a rate would change: how many, what they cost now and what they would cost.
struct RateGroup: Decodable, Equatable {
    let count: Int
    let before: Double
    let after: Double
}

/// `GET /api/charges/apply-rate`: what a yes would change. `earlierPrice` is 0 when there is more than one.
struct RatePreview: Decodable, Equatable {
    let network: String
    let pricePerKwh: Double
    let typical: RateGroup
    let unpriced: RateGroup
    let earlier: RateGroup
    let earlierPrice: Double
    let token: String
}

/// `POST /api/charges/apply-rate/undo`.
struct UndoRateBody: Encodable { let batch: String }

struct UndoRateResult: Decodable, Equatable {
    let undone: Int
    let left: Int
}
