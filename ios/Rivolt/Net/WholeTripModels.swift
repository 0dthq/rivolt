import Foundation

/// `GET /api/ledger/trips` (design key whole_trip): the road trips the server found in a period, newest first.
struct RoadTripList: Decodable, Equatable {
    let currency: String
    let trips: [RoadTrip]
}

struct RoadTrip: Decodable, Equatable, Identifiable {
    let tripId: String
    /// What the person called it; absent when it goes by its dates.
    var name: String?
    let vehicleId: String
    let startedAt: Date
    let endedAt: Date
    let miles: Double
    let driveIds: [String]
    let chargeIds: [String]
    let fastSessions: Int
    let kwhUsed: Double
    let kwhAdded: Double
    let cost: Double
    let estimatedShare: Double?
    let unpricedSessions: Int
    let efficiencyMiPerKwh: Double?

    var id: String { tripId }
    /// The name, or nil when there is none to show.
    var shownName: String? { name.flatMap { $0.isEmpty ? nil : $0 } }
}

/// `GET /api/ledger/trips/{id}`: one road trip there and back, by day. The server owns every total and every sentence that depends on the data;
/// the app words units and dates (`WholeTripLogic`).
struct WholeTrip: Decodable, Equatable {
    struct Plan: Decodable, Equatable {
        let savedTripId: String
        let name: String
        /// 1-based, on one day of a multi-day plan.
        let day: Int?
        /// "linked" (confirmed) or "suggested".
        let status: String
        let comparison: PlanVsActual.Comparison?
    }

    struct Day: Decodable, Equatable, Identifiable {
        /// YYYY-MM-DD, in the zone the trip was asked for.
        let date: String
        let driveIds: [String]
        let chargeIds: [String]
        let miles: Double
        let kwhUsed: Double
        let kwhAdded: Double
        let efficiencyMiPerKwh: Double?
        let chargingMin: Double
        let fastMin: Double
        let cost: Double
        let estimatedCost: Double
        let unpricedSessions: Int
        let startSoc: Double?
        let endSoc: Double?
        /// "none", "compared", "continues" or "pro".
        let planStatus: String
        let plans: [Plan]

        var id: String { date }
    }

    struct Insight: Decodable, Equatable {
        let code: String
        let detail: String
        let date: String?
        let miles: Double?
        let chargeIds: [String]?
    }

    struct Trouble: Decodable, Equatable {
        struct Reason: Decodable, Equatable {
            let state: String
            let text: String
            let count: Int
        }

        struct Worked: Decodable, Equatable {
            let chargeId: String
            let startedAt: Date
            let kwh: Double?
            let minutes: Double
        }

        let startedAt: Date
        let date: String
        let network: String
        let chargeIds: [String]
        let failedAtLeast: Int
        let cutOff: Int
        let reasons: [Reason]
        let worked: Worked?
    }

    /// What only a trip the person put together says about itself (design key own_trips): how many of its activities are no longer in the history.
    struct Own: Decodable, Equatable {
        let missingDrives: Int
        let missingCharges: Int
    }

    let currency: String
    var trip: RoadTrip
    let inProgress: Bool
    let chargingMin: Double
    let fastMin: Double
    /// Drive id to "out", "local" or "back"; empty when positions are missing.
    let directions: [String: String]
    let days: [Day]
    let insights: [Insight]
    let trouble: [Trouble]
    /// Absent on a trip Rivolt found.
    let own: Own?
    /// The person's own trip that is listed instead of this one.
    let replacedBy: OwnTripRef?

    private enum CodingKeys: String, CodingKey { case currency, trip, inProgress, chargingMin, fastMin, directions, days, insights, trouble, own, replacedBy }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        currency = try c.decode(String.self, forKey: .currency)
        trip = try c.decode(RoadTrip.self, forKey: .trip)
        inProgress = try c.decode(Bool.self, forKey: .inProgress)
        chargingMin = try c.decode(Double.self, forKey: .chargingMin)
        fastMin = try c.decode(Double.self, forKey: .fastMin)
        directions = try c.decode([String: String].self, forKey: .directions)
        days = try c.decode([Day].self, forKey: .days)
        // A server from before rivolt#3009 answers null when there is nothing to say; the trip opens all the same.
        insights = try c.decodeIfPresent([Insight].self, forKey: .insights) ?? []
        trouble = try c.decodeIfPresent([Trouble].self, forKey: .trouble) ?? []
        own = try c.decodeIfPresent(Own.self, forKey: .own)
        replacedBy = try c.decodeIfPresent(OwnTripRef.self, forKey: .replacedBy)
    }
}

/// `GET /api/ledger/trips/{id}/card`: what the share card adds for places and the map. The server already cut it to what may be shared: areas and
/// public chargers' names, and the route without its private ends.
struct TripCardExtras: Decodable, Equatable {
    struct Stop: Decodable, Equatable {
        let chargeId: String
        let name: String
    }

    let start: String
    /// The furthest stop, or where the trip ended when it never turned back.
    let end: String
    let stops: [Stop]
    let segments: [String]
    /// The way each segment went ("out", "back" or ""), on a there and back; absent from older servers.
    var ways: [String]?
}

/// The body and the answer of `PUT /api/ledger/trips/{id}/name`. Sent empty, the trip goes by its dates again.
struct TripNameBody: Codable, Equatable {
    var name: String
}
