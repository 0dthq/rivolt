import Foundation

/// `GET /api/service/enabled`: the parts this account has switched on, one by one. A server that predates one sends none (off).
struct ServiceEnabled: Decodable, Equatable {
    var sendToTruck: Bool?
}

/// `GET /api/send-to-truck/{id}`: whether this account may send trips to the truck.
struct SendTripCheck: Decodable, Equatable {
    var canSend: Bool?
}

/// `POST /api/send-to-truck/{id}`: one trip, sent once.
struct SendTripBody: Encodable, Equatable {
    struct Stop: Encodable, Equatable {
        var name: String
        var address: String?
        /// A planned charger's id at Rivian.
        var placeId: String?
        var lat: Double
        var lon: Double
    }

    /// New for every press of Send: the server sends one trip per id.
    var sendId: String
    var stops: [Stop]
    var arrivalPercent: Int?
    var avoidAdapterRequired: Bool
    var routePreferences: RoutePreferences?
}

/// How a send ended: "sent", "refused", "not_sent", or anything else for no clear answer.
struct SendTripOutcome: Decodable, Equatable {
    var result: String
    var reason: String?

    static let unknown = SendTripOutcome(result: "unknown")
}
