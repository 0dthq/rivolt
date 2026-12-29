import Foundation

/// One drive or charge that can be picked for an own road trip: a row of `GET /api/ledger/activities` (design key own_trips).
struct TripActivity: Decodable, Equatable {
    enum Kind: String, Decodable { case drive, charge }

    let kind: Kind
    let id: String
    let vehicleId: String
    /// The day it began on, YYYY-MM-DD, in the zone the list was asked for.
    let date: String
    let startedAt: Date
    let endedAt: Date
    var miles: Double?
    var kwhAdded: Double?
    /// "fast", "home" or "away" for a charge; "home" for a drive that ended there. Absent when it isn't known.
    var place: String?
    /// A plug-in that added nothing.
    var failed: Bool?
    /// Where it was: a charger, its network or an area. None at home or when it isn't known.
    var name: String?
    /// The own trip that already has it.
    var trip: OwnTripRef?

    var key: String { "\(kind.rawValue):\(id)" }
    var isFailed: Bool { failed == true }
}

struct TripActivityList: Decodable, Equatable {
    let activities: [TripActivity]
}

/// Names an own trip. Without dates it began before the history the plan shows.
struct OwnTripRef: Decodable, Equatable {
    let tripId: String
    var name: String?
    var startedAt: Date?
    var endedAt: Date?
}

/// `POST /api/ledger/trips` and `PUT /api/ledger/trips/{id}`: exactly these drives and charges are the trip.
struct OwnTripChoice: Encodable, Equatable {
    let title: String
    let driveIds: [String]
    let chargeIds: [String]
}

struct OwnTripSaved: Decodable, Equatable {
    let tripId: String
}

/// The newest drive's start, from `GET /api/drives`. Nothing else of the row is decoded.
struct LatestDrive: Decodable, Equatable {
    let startedAt: Date
    private enum CodingKeys: String, CodingKey { case startedAt = "StartedAt" }
}
