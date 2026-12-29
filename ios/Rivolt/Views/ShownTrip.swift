import Foundation

/// Everything a trip is planned from, complete: what the form asked for, the stops, and what the trip was saved with.
struct TripInputs: Equatable {
    struct Point: Equatable {
        var lat: Double
        var lon: Double
    }

    /// The place picked to start from; nil: the truck, at `start`.
    var origin: PlaceMatch?
    /// nil until it is known where the truck is.
    var start: Point?
    /// The truck (its id) it was planned for; nil for a trip as it was saved. Not saved with it.
    var truck: String?
    var destination: PlaceMatch
    /// The charge the person typed; nil: the truck's own.
    var soc: Double?
    var target = TripPlanLogic.arrivalTargetPercent
    /// nil for "now"; `leaving` is then the moment it was planned.
    var departure: TripDeparture?
    var leaving = Date()
    /// The places the route passes through, its nights not among them.
    var vias: [PlanVia] = []
    /// Where the truck sleeps, in order; none for a trip of one day. They stay when the trip is planned again, as its stops do.
    var nights: [PlannedNight] = []
    /// The stops are in an order of their own (the person's, or a saved trip's), not by where they fall along the road.
    var customOrder = false
    /// The stops (`PlanVia.key`) the person took out since the trip was opened: they know those are gone.
    var takenOut: Set<Int> = []
    /// The saved inputs, whole. What this app has no control for is planned with and saved again from here.
    var kept: [String: JSONValue] = [:]

    var end: Point { Point(lat: destination.latitude, lon: destination.longitude) }
}

/// A night on the way: the stay, and the fast charger the next day starts at when the stay has none of its own.
struct PlannedNight: Equatable {
    var stay: OvernightCandidates.Candidate
    var morning: OvernightCandidates.FastCharger?
}

/// The trip on screen, as one value: the saved trip it is, the inputs, and the plan made from exactly those inputs. It is only ever replaced
/// in one step, so a plan is never next to the stops, the night or the id of another trip.
struct ShownTrip: Equatable {
    struct Answer: Equatable {
        var plan: TripPlan
        /// The days, for a trip with nights.
        var days: TripMultiday?
        /// `plan` is only the first day of a trip planned or opened with its nights, not a plan of the whole way.
        var planIsFirstDay = false
        /// Nothing was planned since the trip was opened: it is saved back as it came.
        var asSaved = false
    }

    /// Another trip has another id; planning this one again, or saving it, keeps it.
    var id = UUID()
    /// The trip as the server has it; nil: it isn't saved.
    var saved: SavedTrip?
    /// Which stop each of `saved`'s is (`SavedTripLogic.vias`, in that order). Not part of `inputs`: a plan asked for before a save answers brings
    /// back the inputs it was asked with.
    var savedKeys: [Int?] = []
    var inputs: TripInputs?
    /// nil while there is no plan made from `inputs`.
    var answer: Answer?

    /// What to save; nil until there is a plan and a place to leave from.
    var savedInputs: JSONValue? {
        guard let inputs, let answer, let start = inputs.start else { return nil }
        if answer.asSaved { return SavedTripLogic.inputs(opened: inputs.kept, departure: inputs.departure) }
        return SavedTripLogic.inputs(
            origin: (start.lat, start.lon, inputs.origin?.line ?? SavedTripLogic.truckStart), destination: (inputs.end.lat, inputs.end.lon, inputs.destination.line),
            vias: inputs.vias, stays: inputs.nights.map(\.stay), startingSoc: inputs.soc, departure: inputs.departure, target: inputs.target, base: inputs.kept)
    }

    var savedPlan: JSONValue? { answer.flatMap { SavedTripLogic.planBlob(plan: $0.plan, multiday: $0.days) } }

    /// What the plan on screen was made from, as it may go to the truck; never the form's. Nil while there is no plan.
    var made: PlannedTrip? {
        guard let inputs, let answer, let start = inputs.start else { return nil }
        func at(_ p: PlaceMatch) -> TripPlace { TripPlace(lat: p.latitude, lon: p.longitude, label: p.line) }
        let name = inputs.origin.map(\.line).flatMap { $0 == SavedTripLogic.truckStart ? nil : $0 } ?? "Truck"
        let from = TripPlace(lat: start.lat, lon: start.lon, label: name), settings = SavedTripLogic.Settings(inputs.kept)
        // As it was saved: all its nights too, and no target when it was saved with none.
        let stops = answer.asSaved ? SavedTripLogic.stops(inputs.kept).map(at)
            : inputs.vias.map { TripPlace(lat: $0.lat, lon: $0.lon, label: $0.name) } + inputs.nights.map { TripPlace(lat: $0.stay.lat, lon: $0.stay.lon, label: $0.stay.name) }
        return PlannedTrip(places: [from] + stops + [at(inputs.destination)], target: answer.asSaved && inputs.kept["target_soc"] == nil ? nil : inputs.target,
                           hasAdapter: settings.hasAdapter, preferences: settings.avoid)
    }

    /// What the saved trip has and would lose if this one were written over it, by name; not what the person took out.
    var losses: [String] {
        guard let saved, let answer, !answer.asSaved else { return [] }
        let settled = (inputs?.takenOut ?? []).union(inputs?.vias.compactMap(\.key) ?? [])
        return SavedTripLogic.losses(saved, inputs: savedInputs, plan: savedPlan, settled: Set(savedKeys.indices.filter { savedKeys[$0].map(settled.contains) ?? false }))
    }
}
