import Foundation

/// A place a plan was made with.
struct TripPlace: Hashable {
    var lat: Double
    var lon: Double
    var label: String
}

/// What the plan on screen was made from. Kept apart from the form, which moves on while an older plan stays on screen: that one must never be
/// sent with the form's places.
struct PlannedTrip: Equatable {
    /// The start, the stops and the destination.
    var places: [TripPlace]
    var target: Double?
    /// Whether the truck has a Tesla adapter, as a saved trip says it; nil: as the account's planner settings say.
    var hasAdapter: Bool?
    var preferences: RoutePreferences?
}

/// A trip as it can go to the truck.
struct TripToSend: Hashable {
    struct Stop: Hashable {
        var name: String
        var address: String?
        var placeID: String?
        /// A charging stop Rivolt's plan picked, which the person can leave to the truck.
        var planned = false
        var lat: Double
        var lon: Double
    }

    var stops: [Stop]
    var arrivalPercent: Int?
    var avoidAdapter: Bool
    var preferences: RoutePreferences?
}

/// "Send to truck", the web's rules (plan/sendTrip.ts), with no view code.
enum SendTripLogic {
    /// The most places the server takes in one trip, start and end included.
    static let maxStops = 25
    /// As far as the server looks for a via around a planned stop.
    static let matchM = 250.0
    /// How far an end of a route may be from the place it was planned for (the planner moves it to the nearest road). Further off, the plan and
    /// the place don't belong together, and nothing may go out under that name.
    static let endM = 1000.0

    private static func meters(_ lat: Double, _ lon: Double, _ p: TripPlace) -> Double {
        RouteSnap.haversine(.init(lat: lat, lon: lon), .init(lat: p.lat, lon: p.lon))
    }

    private static func nearest(_ lat: Double, _ lon: Double, _ places: [TripPlace]) -> TripPlace? {
        places.map { ($0, meters(lat, lon, $0)) }.filter { $0.1 <= matchM }.min { $0.1 < $1.1 }?.0
    }

    /// The start, every stop on the way in driving order, and the end. A planned charger goes as a place with Rivian's id of it: a send has no
    /// kind of stop. Empty when the route doesn't start and end where `places` do, or a point has no position.
    static func stops(_ route: TripRoute, places: [TripPlace]) -> [TripToSend.Stop] {
        let points = route.waypoints.compactMap { w in w.latitude.flatMap { la in w.longitude.map { (w, la, $0) } } }
        guard points.count >= 2, points.count == route.waypoints.count, let start = places.first, let end = places.last,
              let a = points.first, let b = points.last, meters(a.1, a.2, start) <= endM, meters(b.1, b.2, end) <= endM else { return [] }
        return points.enumerated().map { i, point in
            let (w, lat, lon) = point
            let first = i == 0, last = i == points.count - 1
            let charger = !first && !last && w.isCharger
            let source = w.source.flatMap { $0.isEmpty ? nil : $0 }
            let place = first ? start : last ? end : source == "planner" ? nil : nearest(lat, lon, places)
            let label = [place?.label, w.name].compactMap { $0 }.first { !$0.isEmpty } ?? (first ? "Start" : last ? "Destination" : "Stop")
            return .init(name: charger ? label : SavedTripLogic.shortPlace(label), address: !charger && label.contains(",") ? label : nil,
                         placeID: charger ? w.entityID.flatMap { $0.isEmpty ? nil : $0 } : nil,
                         planned: charger && (source.map { $0 == "planner" } ?? (place == nil)),
                         lat: place?.lat ?? lat, lon: place?.lon ?? lon)
        }
    }

    /// The places one day was planned with, as the planner answered them; a day that ends at a night is named after the night. The app doesn't name
    /// the trip's own ends in its request, so a place without a name takes the one in `known` at that spot. Empty for a day without a start or an end.
    static func places(of day: TripMultiday.Day, known: [TripPlace]) -> [TripPlace] {
        func place(_ p: TripMultiday.Place?, _ name: String? = nil) -> TripPlace? {
            guard let p, let lat = p.latitude, let lon = p.longitude else { return nil }
            return TripPlace(lat: lat, lon: lon, label: [name, p.label, nearest(lat, lon, known)?.label].compactMap { $0 }.first { !$0.isEmpty } ?? "")
        }
        guard let start = place(day.start), let end = place(day.end, day.overnight?.name) else { return [] }
        return [start] + (day.vias ?? []).compactMap { place($0) } + [end]
    }

    /// One day's stops. A day that starts at the backup of the night before leaves from the night's place, where the truck is, and the backup is
    /// its first stop.
    static func stops(of day: TripMultiday.Day, after before: TripMultiday.Day?, known: [TripPlace]) -> [TripToSend.Stop] {
        guard let route = day.plan.best else { return [] }
        let stops = stops(route, places: places(of: day, known: known))
        guard !stops.isEmpty, let before, let backup = TripPlanLogic.backupStart(day, after: before), let c = before.overnightBackup?.charger,
              let lat = c.lat, let lon = c.lon, let night = places(of: before, known: known).last else { return stops }
        return [.init(name: SavedTripLogic.shortPlace(night.label), lat: night.lat, lon: night.lon), .init(name: backup, lat: lat, lon: lon)] + stops.dropFirst()
    }

    /// Nil when there is no trip to send. `hasAdapter` is the account's setting (none reads as no adapter, as on the web), `needsAdapter` whether
    /// this truck uses one at all.
    static func trip(_ stops: [TripToSend.Stop], from planned: PlannedTrip, hasAdapter: Bool?, needsAdapter: Bool) -> TripToSend? {
        guard stops.count >= 2 else { return nil }
        let target = planned.target.flatMap { $0.isFinite && (0...100).contains($0.rounded()) ? Int($0.rounded()) : nil }
        return TripToSend(stops: stops, arrivalPercent: target, avoidAdapter: needsAdapter && (planned.hasAdapter ?? hasAdapter) != true,
                          preferences: planned.preferences)
    }

    /// The stops that go, with the plan's charging stops or without them.
    static func going(_ trip: TripToSend, withCharging: Bool) -> [TripToSend.Stop] { trip.stops.filter { withCharging || !$0.planned } }

    /// The request of one press.
    static func body(_ trip: TripToSend, withCharging: Bool, sendID: String) -> SendTripBody {
        SendTripBody(sendId: sendID, stops: going(trip, withCharging: withCharging).map { .init(name: $0.name, address: $0.address, placeId: $0.placeID, lat: $0.lat, lon: $0.lon) },
                     arrivalPercent: trip.arrivalPercent, avoidAdapterRequired: trip.avoidAdapter, routePreferences: trip.preferences)
    }

    /// The server takes lower case only.
    static func newSendID() -> String { UUID().uuidString.lowercased() }

    /// A request our server turned down sent nothing. Anything else (no connection, a gateway error) says nothing about the trip.
    static func outcome(of error: Error) -> SendTripOutcome {
        switch error {
        case APIError.server(429, _, _): return .init(result: "not_sent", reason: "limit")
        case APIError.server(let status, _, _) where (400..<500).contains(status) && status != 408: return .init(result: "not_sent")
        case APIError.rivianReauth, APIError.planQuota: return .init(result: "not_sent")
        default: return .unknown
        }
    }

    enum Tone { case ok, bad, unsure }

    static func words(_ o: SendTripOutcome) -> (tone: Tone, text: String) {
        switch o.result {
        case "sent": return (.ok, "Rivian accepted the trip. Rivolt can't see whether it is on the truck's screen.")
        case "refused": return (.bad, o.reason == "in_service" ? "Rivian refused the trip because the truck is in service." : "Rivian refused the trip.")
        case "not_sent":
            let why = switch o.reason {
            case "paused": "Rivolt has paused its requests to Rivian for now. Try again later."
            case "busy": "Rivolt is making many requests to Rivian right now. Try again in a minute."
            case "limit": "Too many requests in a short time. Try again in a few minutes."
            case "sign_in": "Your Rivian sign-in has ended. Connect Rivian again in Settings."
            case "role": "Rivolt couldn't see that your Rivian account is an owner or a driver of this truck."
            default: "Try again."
            }
            return (.bad, "The trip was not sent. \(why)")
        default: return (.unsure, "No clear answer came back, so the trip may or may not have arrived. Check the truck's screen before you send it again.")
        }
    }

    /// "2: Diner, Fast charger", or "None".
    static func between(_ stops: [TripToSend.Stop]) -> String {
        let names = stops.dropFirst().dropLast().map(\.name)
        return names.isEmpty ? "None" : "\(names.count): \(names.joined(separator: ", "))"
    }

    static func note(planned: Bool, withCharging: Bool) -> String {
        (planned && withCharging ? "Rivolt's charging stops go along as charging stops. " : "")
            + "The truck may add or change charging stops. If it is already on a route, this trip may replace it."
    }

    static let adapterUnknown = "This trip can't be sent to the truck right now, because Rivolt couldn't read whether you use a Tesla adapter."

    static let otherTruck = "This trip was planned for another truck. Plan it again to send it to this one."

    static let anyTruck = "Your trucks couldn't be loaded when this was planned. Plan again to send it to your truck."

    /// Said again before each next send, until one has gone through.
    static let earlierUnclear = "An earlier send got no clear answer. Check the truck's screen first."

    static let tooMany = "A trip can have at most \(maxStops) places, start and end included."
}
