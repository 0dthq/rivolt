import Foundation

/// The recaps' and the R2 month's part of `GET /api/settings/engagement`.
struct EngagementSetting: Decodable, Hashable {
    let weeklyRecap: Bool
    /// nil: a server that has no such recap.
    let tripRecap: Bool?
    /// "2027-03"; nil when none is kept.
    let r2ArrivalMonth: String?
}

/// `PUT /api/settings/engagement`, one recap at a time. Left out: unchanged. The phone's time zone goes with it, as from the web.
struct RecapBody: Encodable, Equatable {
    var weeklyRecap: Bool?
    var tripRecap: Bool?
    let timezone: String
}

/// `PUT /api/settings/engagement`, the month an R2 is expected. No month is sent as null: the server deletes the one it kept.
struct R2MonthBody: Encodable, Equatable {
    let month: String?
    let timezone: String

    private enum CodingKeys: String, CodingKey { case r2ArrivalMonth, timezone }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(month, forKey: .r2ArrivalMonth)
        try c.encode(timezone, forKey: .timezone)
    }
}

/// A setting that is only on or off, as the server reads and answers it.
struct OnOffSetting: Codable, Hashable {
    let enabled: Bool
}

/// `GET /api/settings/rivian-receipts`: what Rivian billed, read only when the person turned it on.
struct ReceiptsSetting: Decodable, Hashable {
    let optIn: Bool
    /// Whether this server reads receipts for this account.
    let available: Bool
}

struct ReceiptsBody: Encodable, Equatable {
    let optIn: Bool
}

/// `PATCH /api/auth/passkeys/{id}`.
struct PasskeyLabelBody: Encodable, Equatable {
    let label: String
}
