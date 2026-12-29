import Foundation

/// The words and figures of the trip planner, with no view code so a test can see them.
enum TripPlanLogic {
    /// The place search types ahead like the web's LocationSearch (the server allows 20 searches a minute): from this many characters, after this pause, this many matches.
    static let typeAheadMinChars = 3
    static let typeAheadDebounce = Duration.milliseconds(300)
    static let typeAheadCount = 8

    /// "5 h 20 min" or "42 min".
    static func duration(_ seconds: Double) -> String { NowFormat.duration(seconds) }

    /// A distance in metres in the account's unit, whole and (from 60 mi / 100 km) rounded as the web's, so a route's length never gives a position away.
    static func distance(meters: Double, metric: Bool) -> String { MoneyLogic.distance(km: meters / 1000, metric: metric) }

    /// "Arrive 3:20 PM" at the last waypoint, or nil when the plan has no times. The time is the destination's own clock (`timeZone`,
    /// the plan's `destination_tz`; the phone's when the plan names none), with the zone said ("MDT") when it is not the phone's.
    /// When the arrival is not on the day of departure it names the day: "Sat 2:45 AM", or "Oct 31, 2:45 AM" from a week out.
    /// The zone is said too when the start's clock (`startZone`) shows another time, as a day's line does.
    static func arrival(_ route: TripRoute, departure: Date? = nil, timeZone: TimeZone = .current, phoneZone: TimeZone = .current,
                        startZone: TimeZone? = nil) -> String? {
        guard let at = route.waypoints.last?.arrivalTimeUTC?.date else { return nil }
        return when(at, since: departure ?? route.waypoints.first?.departureTimeUTC?.date, timeZone: timeZone, sinceZone: startZone ?? phoneZone, labelAgainst: phoneZone,
                    named: startZone.map { $0.secondsFromGMT(for: at) != timeZone.secondsFromGMT(for: at) } ?? false)
    }

    /// A zone from a plan's IANA name; nil when it names none or an unknown one (the caller then keeps the phone's).
    static func zone(_ name: String?) -> TimeZone? { name.flatMap { $0.isEmpty ? nil : TimeZone(identifier: $0) } }

    /// A time of day in `timeZone`, with the day in front when it is not the day of `since` (read in `sinceZone`), and the zone's
    /// abbreviation after it when `labelAgainst` is given and its clock differs, or always when `named`.
    static func when(_ at: Date, since: Date?, timeZone: TimeZone = .current, sinceZone: TimeZone? = nil, labelAgainst: TimeZone? = nil,
                     named: Bool = false) -> String {
        func parts(_ d: Date, _ z: TimeZone) -> DateComponents {
            var cal = Calendar(identifier: .gregorian)
            cal.timeZone = z
            return cal.dateComponents([.year, .month, .day], from: d)
        }
        var text = at.formatted(Date.FormatStyle(date: .omitted, time: .shortened, timeZone: timeZone))
        if let since {
            let a = parts(at, timeZone), b = parts(since, sinceZone ?? timeZone)
            if a != b {
                var utc = Calendar(identifier: .gregorian)
                utc.timeZone = TimeZone(identifier: "UTC")!
                let days = utc.dateComponents([.day], from: utc.date(from: b)!, to: utc.date(from: a)!).day ?? 0
                if days > 0 && days < 7 {
                    text = "\(at.formatted(Date.FormatStyle(timeZone: timeZone).weekday(.abbreviated))) \(text)"
                } else {
                    text = "\(at.formatted(Date.FormatStyle(timeZone: timeZone).month(.abbreviated).day())), \(text)"
                }
            }
        }
        let differs = labelAgainst.map { $0.secondsFromGMT(for: at) != timeZone.secondsFromGMT(for: at) } ?? false
        if named || differs, let abbr = timeZone.abbreviation(for: at) {
            text += " \(abbr)"
        }
        return text
    }

    /// The charge to arrive with that the planner is asked for unless the person sets one, as on the web (its field starts at 20).
    static let arrivalTargetPercent = 20.0
    /// What the "Arrival battery" control offers: 0 to 100 (the server refuses anything else), in steps of 5.
    static let arrivalTargetRange: ClosedRange<Double> = 0...100
    static let arrivalTargetStep = 5.0

    /// A typed or restored target, kept inside the server's range and on a 5% step.
    static func clampedTarget(_ v: Double) -> Double {
        guard v.isFinite else { return arrivalTargetPercent }
        return min(arrivalTargetRange.upperBound, max(arrivalTargetRange.lowerBound, (v / arrivalTargetStep).rounded() * arrivalTargetStep))
    }

    /// Said when the plan ends below the arrival target; nil otherwise.
    static func lowArrival(_ soc: Double?, target: Double = arrivalTargetPercent) -> String? {
        guard let soc, soc < target else { return nil }
        return "That is below the \(Int(target))% arrival target. Add a charging stop or start with more charge."
    }

    /// Driving longer than this in a day is offered as two: the person's "Driving per day" (8 h until they change it), the one number the
    /// planner splits days by, searches for a stay by, and names in its messages.
    static var longDriveSeconds: Double { DrivingBudget.hours * 3600 }

    static func isLongDrive(_ route: TripRoute) -> Bool {
        (route.totalDriveDurationSec ?? 0) > longDriveSeconds && route.destinationReached != false
    }

    /// A drive worth asking about the daily limit for: longer than the shortest limit on offer.
    static func offersDrivingPerDay(_ route: TripRoute) -> Bool {
        (route.totalDriveDurationSec ?? 0) > DrivingBudget.range.lowerBound * 3600 && route.destinationReached != false
    }

    /// Where the route goes, for finding a place to sleep: the waypoints in order.
    static func path(_ route: TripRoute) -> [[Double]] {
        route.waypoints.compactMap { w in w.latitude.flatMap { la in w.longitude.map { [la, $0] } } }
    }

    /// The search runs along the road line when there is one (thinned to a few hundred points), else the plan's waypoints: between
    /// sparse waypoints a straight line can leave the road by tens of kilometres, and the search area with it.
    static func overnightRequest(_ route: TripRoute, roadLine: [RouteSnap.Coord] = []) -> OvernightCandidatesRequest {
        let line = thin(roadLine, to: 600).map { [$0.lat, $0.lon] }
        return OvernightCandidatesRequest(path: line.count >= 2 ? line : path(route), driveSec: route.totalDriveDurationSec, budgetHours: DrivingBudget.hours, kinds: ["hotel", "campground"])
    }

    /// At most `limit` points, evenly spread, keeping both ends.
    static func thin(_ line: [RouteSnap.Coord], to limit: Int) -> [RouteSnap.Coord] {
        guard line.count > limit, limit >= 2 else { return line }
        let step = Double(line.count - 1) / Double(limit - 1)
        return (0..<limit).map { line[min(line.count - 1, Int((Double($0) * step).rounded()))] }
    }

    /// What to say when no stay is in range, as the web does: how far the search looked on each side of the point the day's driving
    /// budget runs out (minutes become a distance at the route's own average speed), and how far in that point is.
    static func noStaysLine(_ found: OvernightCandidates, driveSec: Double?, metric: Bool) -> String {
        let generic = "No hotel or campground with a listed charger near where the first day would end. Add a stop of your own instead."
        guard let t = found.target, let route = found.routeM, route > 0, let drive = driveSec, drive > 0,
              let before = t.windowBeforeMin, before > 0, let after = t.windowAfterMin, after > 0 else { return generic }
        func metres(_ min: Double) -> String { distance(meters: min * 60 * route / drive, metric: metric) }
        var line = "No hotel or campground with a listed charger within about \(metres(before)) before or \(metres(after)) after your \(DrivingBudget.label(DrivingBudget.hours)) point"
        if let along = t.alongM, along > 0 { line += " (about \(distance(meters: along, metric: metric)) in)" }
        return line + ". Add a stop of your own instead."
    }

    /// "Nearest listed stay: Name, about 3.3 h short of the day (about 5 h in)." for each side the server found one, before first.
    static func nearestLines(_ found: OvernightCandidates) -> [String] {
        func hours(_ s: Double) -> String { NumberText.fixed(abs(s) / 3600, 1) }
        return [found.nearest?.before, found.nearest?.after].compactMap { n -> String? in
            guard let n, let off = n.offsetSec else { return nil }
            let name = n.name ?? "a stay"
            let side = off < 0 ? "\(hours(off)) h short of the day" : "\(hours(off)) h past the day"
            let into = n.driveSec.map { " (about \(hours($0)) h in)" } ?? ""
            return "Nearest listed stay: \(name), about \(side)\(into)."
        }
    }

    /// The whole empty answer: how far the search looked, then the nearest listed stay on each side.
    static func noStaysMessage(_ found: OvernightCandidates, driveSec: Double?, metric: Bool) -> String {
        ([noStaysLine(found, driveSec: driveSec, metric: metric)] + nearestLines(found)).joined(separator: "\n")
    }

    /// A hotel with no charger listed: says so, and names the fast charger the next morning starts at.
    static func fallbackLine(_ s: OvernightCandidates.FallbackStay, metric: Bool) -> String {
        guard let f = s.fastCharger else { return "No charger listed here." }
        var line = "No charger listed here. Nearest fast charger: \(f.name ?? "a fast charger")"
        // Within 150 m it is next door: a distance that small would be a position, and "0 mi away" reads wrong. A power is said only
        // when the listing gave one (almost none do), never worked out from the network.
        if let d = f.distanceM { line += d < 150 ? ", right next to it" : ", \(distance(meters: d, metric: metric)) away" }
        if let kw = f.maxPowerKw, kw > 0 { line += " (\(Int(kw.rounded())) kW)" }
        return line + "."
    }

    /// The credit the OpenStreetMap hotels need wherever they show, and the licence it links to.
    static let osmCredit = "© OpenStreetMap contributors"
    static let odblURL = "https://opendatacommons.org/licenses/odbl/1-0/"

    /// A stay with no listed charger as a night: no charging there, so the truck leaves on what it arrived with.
    static func candidate(_ s: OvernightCandidates.FallbackStay) -> OvernightCandidates.Candidate {
        .init(name: s.name, lat: s.lat, lon: s.lon, l2Kw: 0, detourM: s.detourM, kind: "hotel")
    }

    /// DC fast chargers of at least this power are shown along a route; slower ones are clutter for a truck.
    static let alongMinKw = 100.0

    /// The request for the chargers along a route: the road line when there is one (thinned), else the plan's waypoints.
    static func alongRequest(_ route: TripRoute, roadLine: [RouteSnap.Coord]) -> ChargersAlongRequest {
        let line = thin(roadLine, to: 1500).map { [$0.lat, $0.lon] }
        return ChargersAlongRequest(path: line.count >= 2 ? line : path(route), filter: "dcfc", minPowerKw: alongMinKw)
    }

    /// "Sample Fast Charge · 250 kW · Example Network" for a charger picked on the map.
    static func alongLine(_ c: AlongCharger) -> String {
        var parts = [c.name ?? "Fast charger"]
        if let kind = ChargerLabels.kind(kw: c.maxPowerKW, dc: c.isDCFC) { parts.append(ChargerLabels.stationLine(kind, ratedKw: c.maxPowerKW)) }
        if let n = c.evNetwork, !n.isEmpty { parts.append(n) }
        return parts.joined(separator: " · ")
    }

    /// "12 fast chargers within reach of the route" (a listing; whether one is free or working isn't checked).
    static func alongCount(_ n: Int) -> String {
        n == 0 ? "No fast chargers of 100 kW or more are listed near this route." : "\(n) fast charger\(n == 1 ? "" : "s") of 100 kW or more near the route. Listings only: Rivolt can't tell whether one is free or working."
    }

    /// "Hotel · Level 2 charger, about 7 kW" for the list of places to sleep; the power is the listing's, never a promise.
    static func candidateLine(_ c: OvernightCandidates.Candidate, metric: Bool) -> String {
        var parts: [String] = [ChargerLabels.label(c.kind == "campground" ? .camping : .hotel)]
        if let kw = c.l2Kw, kw > 0 { parts.append("\(c.l2KwAssumed == true ? "about " : "")\(Int(kw.rounded())) kW listed") }
        if let d = c.detourM, d >= 500 { parts.append("\(distance(meters: d, metric: metric)) off the route") }
        return parts.joined(separator: " · ")
    }

    /// Two days, split at the stay the person picked. The charge and the truck are the server's to fill in.
    static func multidayRequest(vehicleID: String?, startingSoc: Double?, packKwh: Double?, startAt: Date, startLocal: String? = nil,
                                origin: (lat: Double, lon: Double), destination: (lat: Double, lon: Double),
                                stay: OvernightCandidates.Candidate, morningCharger: OvernightCandidates.FastCharger? = nil,
                                vias: [PlanVia] = [], timeZone: TimeZone = .current, target: Double = arrivalTargetPercent,
                                settings: SavedTripLogic.Settings = .init(), saved: SavedTripLogic.Night? = nil) -> TripMultidayRequest {
        let rest = saved ?? SavedTripLogic.Night(stay)
        // A stay with no charger of its own starts the next day at a fast charger, planned as that day's first stop.
        let morning = morningCharger.flatMap { c in c.lat.flatMap { la in c.lon.map { TripPoint(lat: la, lon: $0, label: c.name, entityId: c.entityId) } } }
        let night = nightIndex(vias, origin: origin, stay: (stay.lat, stay.lon), destination: destination)
        let points = vias.map { TripPoint(lat: $0.lat, lon: $0.lon, label: $0.name, entityId: $0.entityID) }
        func some(_ p: [TripPoint]) -> [TripPoint]? { p.isEmpty ? nil : p }
        return TripMultidayRequest(
            vehicleId: vehicleID, startingSoc: startingSoc, packKwh: packKwh, startAt: rfc3339(startAt), startLocal: startLocal, tz: timeZone.identifier,
            driveMode: settings.driveMode, hasAdapter: settings.hasAdapter, routePreferences: settings.avoid, targetArrivalSocPercent: target, origin: TripPoint(lat: origin.lat, lon: origin.lon),
            days: [
                TripDayRequest(vias: some(Array(points[..<night])), end: TripPoint(lat: stay.lat, lon: stay.lon, label: stay.name), targetArrivalSocPct: target,
                               overnight: .init(l2Kw: rest.l2Kw, until: rest.until, maxSocPct: rest.maxSoc, name: stay.name, hookup: rest.hookup)),
                TripDayRequest(vias: some((morning.map { [$0] } ?? []) + points[night...]), end: TripPoint(lat: destination.lat, lon: destination.lon), targetArrivalSocPct: target),
            ],
            maxOvernightSocPct: rest.maxSoc)
    }

    /// "Leave 8:43 AM · arrive 5:10 PM at about 18%" for one day. The day leaves on the clock of `departZone` and arrives on the
    /// clock of `arriveZone` (the day's `end_tz`). When the two clocks differ both zones are named, the phone's too: "Leave 5:56 PM · arrive
    /// 5:40 PM PST" reads as an arrival before the start. When they agree, the zone is named only if it is not the phone's.
    static func dayLine(_ day: TripMultiday.Day, since: Date?, departZone: TimeZone = .current, arriveZone: TimeZone = .current,
                        phoneZone: TimeZone = .current, sinceZone: TimeZone? = nil) -> String {
        var parts: [String] = []
        let apart = day.departAt?.date != nil && day.arriveAt?.date.map { departZone.secondsFromGMT(for: $0) != arriveZone.secondsFromGMT(for: $0) } == true
        if let d = day.departAt?.date {
            parts.append("Leave \(when(d, since: since, timeZone: departZone, sinceZone: sinceZone ?? phoneZone, labelAgainst: phoneZone, named: apart))")
        }
        if let a = day.arriveAt?.date {
            parts.append("arrive \(when(a, since: day.departAt?.date, timeZone: arriveZone, sinceZone: departZone, labelAgainst: phoneZone, named: apart))\(day.plan.best.map(chargesLonger) == true ? " or later" : "")")
        }
        var line = parts.joined(separator: " · ")
        if let soc = day.arrivalSoc { line += "\(line.isEmpty ? "A" : " a")t about \(Int(soc.rounded()))%" }
        return line
    }

    /// "Parked about 10 h, charging to 80%" for the night after a day.
    static func nightLine(_ o: TripMultiday.Overnight) -> String {
        var parts: [String] = []
        if let h = o.parkedHours, h > 0 { parts.append("Parked about \(Int(h.rounded())) h") }
        if let kw = o.l2Kw, kw > 0 { parts.append("Level 2 at \(Int(kw.rounded())) kW listed") } else { parts.append("no charger") }
        if let p = o.postChargeSocPct, (o.addedKwh ?? 0) > 0 { parts.append("to about \(Int(p.rounded()))%") }
        return parts.joined(separator: " · ")
    }

    /// The backup fast charger `day` starts from because the charger of the night before did not work: the web plans such a day from there
    /// ("The charger here did not work"). Read from the days themselves, so a saved trip says it too; nil for any other day. A backup that is
    /// also the night's place (one listing with Level 2 and a fast charger) goes by "Backup fast charger": every normal trip starts there too.
    static func backupStart(_ day: TripMultiday.Day, after before: TripMultiday.Day?) -> String? {
        guard let c = before?.overnightBackup?.charger, let start = day.start, let label = start.label,
              let lat = start.latitude, let lon = start.longitude, let cLat = c.lat, let cLon = c.lon else { return nil }
        let name = c.name.flatMap { $0.isEmpty || $0 == before?.end?.label ? nil : $0 }
        guard label == name ?? "Backup fast charger",
              RouteSnap.haversine(.init(lat: lat, lon: lon), .init(lat: cLat, lon: cLon)) <= 50 else { return nil }
        return name ?? "the backup fast charger"
    }

    /// Under a night: what it charges, or that its charger did not work and where the next day starts.
    static func nightLine(_ o: TripMultiday.Overnight, of day: TripMultiday.Day, next: TripMultiday.Day?) -> String {
        guard let next, let start = backupStart(next, after: day) else { return nightLine(o) }
        let parked = o.parkedHours.flatMap { $0 > 0 ? "Parked about \(Int($0.rounded())) h · " : nil } ?? ""
        return "\(parked)You said the charger here did not work. Day \(next.index) starts at \(start)."
    }

    /// Under a day that starts at the backup: the drive and the charge that come first.
    static func backupFirstLine(_ day: TripMultiday.Day, after before: TripMultiday.Day?) -> String? {
        guard let start = backupStart(day, after: before) else { return nil }
        let to = day.departureSoc.map { " to \(Int($0.rounded()))%" } ?? ""
        return "Drive to \(start) and charge\(to) first. This day doesn't count that drive or charge."
    }

    /// What stopped a trip of several days; nil when nothing did. The server ends the days at one the truck doesn't get through, and `failedDay` is
    /// then that day when it is the last one asked for, else the one after it. Any other failed day couldn't be planned at all.
    static func stoppedLine(_ trip: TripMultiday) -> String? {
        if let last = trip.days.last, last.destinationReached == false || last.plan.best.map(getsThere) == false {
            return (trip.failedDay ?? 0) > last.index ? "Day \(last.index) doesn't get there, so the days after it are left out." : "Day \(last.index) doesn't get there."
        }
        return trip.failedDay.map { "Day \($0) couldn't be planned. Try another place to sleep." }
    }

    /// The one-line summary under the route: how long it takes and how far.
    static func summary(_ route: TripRoute, metric: Bool) -> String {
        summary(meters: route.totalDriveDistanceMeters, driveSec: route.totalDriveDurationSec, chargeSec: route.totalChargingDurationSec, longer: chargesLonger(route), metric: metric)
    }

    /// A charge on the way takes longer than the plan's minutes: those, and every time after it, are the least it could be.
    static func chargesLonger(_ route: TripRoute) -> Bool { route.waypoints.contains { $0.chargeLonger != nil } }

    private static func summary(meters: Double?, driveSec: Double?, chargeSec: Double?, longer: Bool, metric: Bool) -> String {
        var parts: [String] = []
        if let meters { parts.append(distance(meters: meters, metric: metric)) }
        if let driveSec { parts.append("\(duration(driveSec)) driving") }
        if let chargeSec, chargeSec > 0 { parts.append("\(duration(chargeSec))\(longer ? " or more" : "") charging") }
        return parts.joined(separator: " · ")
    }

    /// The line under the trip's name on the map screen, for what the day chips show: all the days together, or the day picked. `days` is nil
    /// for a trip of one day, which has only `plan`. (A trip of several days keeps its first day in `plan` too.)
    static func summary(plan: TripPlan?, days: [TripMultiday.Day]?, day: Int?, metric: Bool) -> String? {
        guard let days else { return plan?.best.map { summary($0, metric: metric) } }
        let routes = days.filter { day == nil || $0.index == day }.compactMap(\.plan.best)
        guard !routes.isEmpty else { return nil }
        // A figure one of the days lacks is left out: the rest would read as the whole trip's.
        func sum(_ v: (TripRoute) -> Double?) -> Double? {
            let known = routes.compactMap(v)
            return known.count == routes.count ? known.reduce(0, +) : nil
        }
        return summary(meters: sum { $0.totalDriveDistanceMeters }, driveSec: sum { $0.totalDriveDurationSec },
                       chargeSec: routes.compactMap(\.totalChargingDurationSec).reduce(0, +), longer: routes.contains(where: chargesLonger), metric: metric)
    }

    /// The plan says the truck gets to the end of this route.
    static func getsThere(_ route: TripRoute) -> Bool { route.destinationReached != false && (route.batteryEmptyToDestMeters ?? 0) <= 0 }

    /// "1 charging stop", "3 charging stops", or "No charging stop needed"; one that doesn't get there never says none is needed.
    static func stopsTitle(_ route: TripRoute) -> String {
        let n = route.chargingStops.count
        if n == 0 && (route.totalChargingDurationSec ?? 0) > 0 { return "Charging" }
        return n == 0 ? (getsThere(route) ? "No charging stop needed" : "No charging stop") : "\(n) charging \(n == 1 ? "stop" : "stops")"
    }

    /// Under the stops title when there are no stops to list. A plan that charges never says the battery needs none: if its stops
    /// can't be read, it says how long it charges and that they aren't listed.
    static func noStopsLine(_ route: TripRoute) -> String {
        if let c = route.totalChargingDurationSec, c > 0 {
            return "This plan charges for about \(duration(c)), but its stops aren't listed here."
        }
        return getsThere(route) ? "The battery reaches the destination without charging." : "The battery doesn't reach the destination, and this plan has no stop to charge at."
    }

    /// The causes the server names, as the reason a charge was raised.
    private static let raisedBy = ["cold": "cold", "heat": "heat", "headwind": "headwind", "rain": "rain", "snow": "snow", "setup": "your truck's setup"]
    private static let longerIn = ["cold": "longer in this cold", "heat": "longer in this heat", "headwind": "longer into this headwind", "rain": "longer in this rain",
                                   "snow": "longer in this snow", "setup": "longer with your truck's setup"]
    private static let because = ["cold": "In this cold", "heat": "In this heat", "headwind": "Into this headwind", "rain": "In this rain", "snow": "In this snow",
                                  "setup": "With your truck's setup"]

    /// "Charge to 74% instead of 62%: cold": a charge the server raised to cover the next leg; nil when it wasn't. Over 80% a fast charge slows down
    /// a lot. `limit` is the truck's charge limit as last read: the truck stops there, so it has to be set higher first. The web's words.
    static func raisedLine(_ s: TripWaypoint, limit: Double?) -> String? {
        guard let d = s.departureSoC, let p = s.plannedDepartureSoC else { return nil }
        let to = Int(d.rounded()), from = Int(p.rounded())
        guard to > from else { return nil }
        let slow = to > 80 ? ". The last part, over 80%, takes much longer" : ""
        let first = (limit.map { $0 > 0 && Int($0.rounded()) < to } ?? false) ? ". Set the truck's charge limit to \(to)% first" : ""
        return "Charge to \(to)% instead of \(from)%: \(raisedBy[s.chargeLonger ?? ""] ?? "the weather")\(slow)\(first)"
    }

    /// Why the corrected plan doesn't get there and what helps, in the web's words; nil when the correction isn't what stops it.
    static func unreachableLine(_ route: TripRoute, _ adj: TripWeatherAdjustment?, destination: String?) -> String? {
        guard let u = adj?.unreachable, route.waypoints.indices.contains(u.waypoint) else { return nil }
        let last = u.waypoint == route.waypoints.count - 1
        let own = placeOnly(route.waypoints[u.waypoint].name)
        let name = last ? [placeOnly(destination), own].first { !$0.isEmpty } ?? "your destination" : own.isEmpty ? "the next stop" : own
        let help = u.leaveWith.map { "Leave with \(Int($0.rounded()))%." } ?? (u.addStop == true ? "Add a stop." : "Leave with more charge or add a stop.")
        return "\(because[u.cause] ?? "In this weather") you wouldn't reach \(name). \(help)"
    }

    /// A place's own name inside a sentence: "Sample Store (Pine Hollow, CO) [Example Charging]" is "Sample Store". What stands in brackets goes before
    /// the text is cut at its first comma, which could be inside them.
    static func placeOnly(_ name: String?) -> String {
        let whole = (name ?? "").trimmingCharacters(in: .whitespaces)
        let bare = whole.replacingOccurrences(of: #"\([^()]*\)|\[[^\[\]]*\]"#, with: "", options: .regularExpression)
        let head = (bare.split(separator: ",", omittingEmptySubsequences: false).first ?? "").split(whereSeparator: \.isWhitespace).joined(separator: " ")
        return head.isEmpty ? whole : head
    }

    /// "200 kW · 25 min · 31% to 72%", leaving out what the plan did not say.
    static func stopDetail(_ s: TripWaypoint) -> String {
        /// A raised charge has its reason in a line of its own (`raisedLine`).
        let longer = s.chargeLonger.map { raisedLine(s, limit: nil) != nil ? " or more" : ", \(longerIn[$0] ?? "longer in this weather")" } ?? ""
        var parts: [String] = []
        if let kw = s.maxPowerKW, kw > 0 {
            // The stop's own station rating, with its type word (Fast above the AC ceiling, else Medium).
            parts.append(ChargerLabels.kind(kw: kw).map { "\(ChargerLabels.label($0)) · \(Int(kw.rounded())) kW" } ?? "\(Int(kw.rounded())) kW")
        }
        if s.notReached == true { return (parts + ["Not reached"]).joined(separator: " · ") }
        if let c = s.chargeDurationSec, c > 0 { parts.append(duration(c) + longer) }
        if let a = s.arrivalSoC, let d = s.departureSoC { parts.append("\(Int(a.rounded()))% to \(Int(d.rounded()))%") }
        return parts.joined(separator: " · ")
    }

    /// Each charging stop's leg (metres from the stop before it, or from the start) and the last leg to the destination, from the
    /// plan's distances from the start. A leg is nil where the plan gives none (a distance of 0 past the start means missing).
    static func legs(_ route: TripRoute) -> (stops: [Double?], last: Double?) {
        var prev = 0.0
        var stops: [Double?] = []
        var last: Double?
        for w in route.waypoints {
            guard let d = w.distanceFromOriginMeters, d > 0 else {
                if w.isCharger { stops.append(nil) }
                continue
            }
            if w.isCharger {
                stops.append(d >= prev ? d - prev : nil)
                prev = d
            } else if w.waypointType?.lowercased() == "destination" {
                last = d >= prev ? d - prev : nil
            }
        }
        return (stops, last)
    }

    /// "172 mi from the start", "130 mi from the last stop".
    static func legLine(_ meters: Double?, first: Bool, metric: Bool) -> String? {
        guard let meters, meters > 0 else { return nil }
        return "\(distance(meters: meters, metric: metric)) from \(first ? "the start" : "the last stop")"
    }

    /// What charging at stop `index` is expected to cost, always an estimate; the stop's own price at the charger when there is none.
    static func stopCostLine(_ cost: TripCost?, index: Int) -> String? {
        guard let stops = cost?.breakdown, stops.indices.contains(index), let cur = cost?.currency else { return nil }
        let s = stops[index]
        guard let low = s.costLow, let high = s.costHigh else { return "Price shown at the charger." }
        let l = NumberText.money(low, cur), h = NumberText.money(high, cur)
        return "About \(abs(high - low) < 0.005 ? l : "\(l) to \(h)") (estimate)"
    }

    /// What to say when the battery would not reach the destination; nil when it does (or the plan does not say).
    static func shortfall(_ route: TripRoute, metric: Bool) -> String? {
        guard !getsThere(route) else { return nil }
        if let m = route.batteryEmptyToDestMeters, m > 0 {
            return "The battery would run out about \(distance(meters: m, metric: metric)) before the destination. Start with more charge, or add a stop."
        }
        return "This route doesn't reach the destination. Start with more charge, or add a stop."
    }

    /// The fast-charging estimate, always called an estimate: "About $11.50 to $14.00 for the fast-charging stops (estimate)".
    static func costLine(_ cost: TripCost?) -> String? {
        guard let c = cost, let low = c.dcfcSpendLow, let high = c.dcfcSpendHigh, (c.pricedStops ?? 0) > 0, let cur = c.currency else { return nil }
        let l = NumberText.money(low, cur), h = NumberText.money(high, cur)
        let range = abs(high - low) < 0.005 ? l : "\(l) to \(h)"
        let unpriced = (c.unpricedStops ?? 0) > 0 ? " Some stops have no price yet and are left out." : ""
        return "About \(range) for the fast-charging stops (estimate).\(unpriced)"
    }

    /// What charging the same energy at home would cost, as a comparison; nil without a home figure.
    static func homeLine(_ cost: TripCost?) -> String? {
        guard let c = cost, let home = c.homeEquivalent, home > 0, let cur = c.currency else { return nil }
        return "The same energy at home: about \(NumberText.money(home, cur)) (estimate)."
    }

    /// RFC 3339 in UTC for a departure time, as the server takes it.
    static func rfc3339(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f.string(from: date)
    }

    /// The request for a trip: the truck's charge only when the person set one, the departure only when it is not now.
    static func request(vehicleID: String?, origin: (lat: Double, lon: Double), destination: (lat: Double, lon: Double),
                        startingSoc: Double?, departAt: Date?, departLocal: String? = nil, packKwh: Double?, target: Double = arrivalTargetPercent,
                        vias: [PlanVia] = [], settings: SavedTripLogic.Settings = .init()) -> TripPlanRequest {
        // The person's own stops go between the two ends, as waypoints the route passes through.
        let between = vias.map { TripPlanWaypoint(latitude: $0.lat, longitude: $0.lon, waypointType: "waypoint", entityId: $0.entityID) }
        return TripPlanRequest(
            vehicleId: vehicleID, startingSoc: startingSoc, originBearing: 0, departAt: departAt.map(rfc3339), departLocal: departLocal,
            waypoints: [TripPlanWaypoint(latitude: origin.lat, longitude: origin.lon, waypointType: "origin")] + between
                + [TripPlanWaypoint(latitude: destination.lat, longitude: destination.lon, waypointType: "destination")],
            targetArrivalSocPercent: target, driveMode: settings.driveMode, hasAdapter: settings.hasAdapter, routePreferences: settings.avoid, packKwh: packKwh)
    }

    /// How many of the stops, kept in their order, come before the night at `stay`: the split that makes the whole way shortest.
    static func nightIndex(_ vias: [PlanVia], origin: (lat: Double, lon: Double), stay: (lat: Double, lon: Double), destination: (lat: Double, lon: Double)) -> Int {
        let way = [origin] + vias.map { ($0.lat, $0.lon) } + [destination]
        func apart(_ a: (lat: Double, lon: Double), _ b: (lat: Double, lon: Double)) -> Double {
            let x = (a.lon - b.lon) * cos((a.lat + b.lat) / 2 * .pi / 180), y = a.lat - b.lat
            return (x * x + y * y).squareRoot()
        }
        func detour(_ i: Int) -> Double { apart(way[i], stay) + apart(stay, way[i + 1]) - apart(way[i], way[i + 1]) }
        return (0...vias.count).min { detour($0) < detour($1) } ?? 0
    }

    /// The vias in the order the route reaches them: by the nearest point of the road line (the order they were added when there is no line).
    static func orderedVias(_ vias: [PlanVia], along line: [RouteSnap.Coord]) -> [PlanVia] {
        guard line.count >= 2, vias.count > 1 else { return vias }
        func index(_ v: PlanVia) -> Int {
            line.indices.min { a, b in near(line[a], v) < near(line[b], v) } ?? 0
        }
        return vias.sorted { index($0) < index($1) }
    }

    /// The stops with the one at `i` moved a place earlier (-1) or later (1); nil at the ends or when it is not there.
    static func moved(_ vias: [PlanVia], at i: Int, by step: Int) -> [PlanVia]? {
        guard vias.indices.contains(i), step == -1 || step == 1 else { return nil }
        let j = i + step
        guard vias.indices.contains(j) else { return nil }
        var out = vias
        out.swapAt(i, j)
        return out
    }

    private static func near(_ c: RouteSnap.Coord, _ v: PlanVia) -> Double {
        RouteSnap.haversine(RouteSnap.Point(lat: c.lat, lon: c.lon), RouteSnap.Point(lat: v.lat, lon: v.lon))
    }

    /// How far a place is from the road line, in metres (to its nearest vertex: a thinned line makes this a little long, never short by much); nil
    /// without a line.
    static func offRouteMeters(lat: Double, lon: Double, line: [RouteSnap.Coord]) -> Double? {
        guard line.count >= 2 else { return nil }
        let p = RouteSnap.Point(lat: lat, lon: lon)
        return line.map { RouteSnap.haversine(RouteSnap.Point(lat: $0.lat, lon: $0.lon), p) }.min()
    }

    /// "about 3 mi off the route" (under 400 m: "right on the route").
    static func offRouteLine(_ meters: Double?, metric: Bool) -> String? {
        guard let meters else { return nil }
        if meters < 400 { return "right on the route" }
        return "about \(distance(meters: meters, metric: metric)) off the route"
    }

    /// What to say under the place field when a search failed: the geocoder allows 20 a minute per person, so a 429 is a quiet
    /// "wait a moment" (the type-ahead never retries on its own); anything else is said as a planning failure is.
    static func searchFailure(_ error: Error) -> String {
        if case APIError.server(429, _, _) = error { return "Too many searches, wait a moment." }
        return failure(error)
    }

    /// Runs a plan once more after the server's Retry-After (at most 10 s) when it said it is reconnecting.
    /// Only once: every plan spends the shared planner quota.
    static func retryOnceAfterReconnect<T>(
        sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
        _ run: () async throws -> T
    ) async throws -> T {
        do {
            return try await run()
        } catch APIError.server(503, _, let retryAfter?) {
            try await sleep(.seconds(min(retryAfter, 10)))
            return try await run()
        }
    }

    /// The From row with no place picked: where the truck is, or, when the server marked its fix last-known (old, and the truck has not
    /// driven since), where it was parked and when it was last seen there, in the web's words.
    static func truckStartLine(_ start: PlanStart.Position?, now: Date = .now) -> String {
        guard let start, start.lastKnown == true, let at = start.at else { return "Where the truck is" }
        return "Parked truck, last seen \(NowFormat.ago(now.timeIntervalSince(at)))"
    }

    /// What to tell the person when planning failed. Never the server's own text.
    /// `singleDay` is a plan with no overnight and no re-plan from the truck: the server refuses one only to an account for which all planning is Pro.
    static func failure(_ error: Error, singleDay: Bool = false) -> String {
        switch error {
        case APIError.rivianReauth:
            return "Rivian needs to be reconnected. Do that in Settings, under Rivian account, then plan again."
        case APIError.planQuota(let after):
            if let after, after > 0 { return "You've used this hour's planning allowance. Try again in about \(max(1, Int((Double(after) / 60).rounded(.up)))) min." }
            return "You've used this hour's planning allowance. Try again in a while."
        case APIError.server(let status, let message, let retryAfter):
            switch status {
            case 402: return singleDay ? ProCopy.plannerAllPro : ProCopy.plannerLimit
            // The server that holds this account's Rivian connection did not answer (a 503 that says when to retry): seconds, not an outage.
            case 503 where retryAfter != nil: return "Reconnecting to Rivian. Nothing is wrong with your trip. Try again in a moment."
            // No truck linked to the account: the server cannot plan with Rivian, whatever starting charge was set.
            case 400 where message.range(of: "vehicle_id required|no vehicle linked", options: [.regularExpression, .caseInsensitive]) != nil:
                return "Connect your Rivian to plan a trip. Rivolt plans with Rivian's planner, which needs a connected truck. Connect it in Settings, under Rivian account, then plan again."
            case 400: return "That trip couldn't be planned. Check the places and the time."
            case 403: return "This server doesn't allow trip planning from the app."
            case 404: return "Trip planning isn't turned on for this server."
            case 409: return "The truck hasn't reported where it is. Pick a starting place."
            case 429: return "Too many requests. Wait a minute, then try again."
            case 500...599: return "The planner isn't answering right now. Try again in a minute."
            default: break
            }
        default: break
        }
        return UserFacingError.words(error)
    }
}

/// How long the person is willing to drive in a day, for the trip planner: 4 to 14 h in whole-hour steps, 8 h until changed, kept on this device.
/// The server's overnight search takes it as `budget_hours`.
enum DrivingBudget {
    static let key = "rivolt.drivingHoursPerDay"
    static let range = 4.0...14.0
    static let step = 1.0
    static let standard = 8.0

    static func clamped(_ v: Double) -> Double {
        guard v.isFinite else { return standard }
        return min(range.upperBound, max(range.lowerBound, (v / step).rounded() * step))
    }

    static var hours: Double { clamped(UserDefaults.standard.object(forKey: key) as? Double ?? standard) }

    /// "8 h".
    static func label(_ h: Double) -> String { "\(Int(h.rounded())) h" }
}

/// A place the person added for the route to pass through (a charger picked on the map). The planner passes through it and decides where to charge;
/// it is a stop on the route, not a promise of a charge there.
struct PlanVia: Equatable, Identifiable {
    var lat: Double
    var lon: Double
    var name: String
    var entityID: String?
    /// The same stop has the same key as long as the trip is on screen, also after it was moved or saved: its place in the opened trip's
    /// `extra_stops`, else a number of its own (`ShownTrip.savedKeys` has those of the saved trip).
    var key: Int?
    var id: String { "\(lat),\(lon)" }
}

/// The what-if preview: building the request from the plan on screen, and the words for its answer (DA's rules: the change in time leads, a clock time is
/// secondary and an estimate, charge is only a change, warnings are one-way, and the estimate is always said to be one).
enum WhatIfLogic {
    static let notice = "Estimate. Rivian will re-plan and may change charging stops and times."
    static let roughNote = "Rough estimate: the routing was unavailable, so this is a straight-line guess."

    /// The plan's stops as the preview takes them.
    static func stops(_ route: TripRoute) -> [WhatIfStop] {
        let n = route.waypoints.count
        return route.waypoints.enumerated().compactMap { i, w in
            guard let la = w.latitude, let lo = w.longitude else { return nil }
            let source = w.source ?? (i == 0 ? "origin" : i == n - 1 ? "destination" : (w.isCharger ? "planner" : "via"))
            return WhatIfStop(lat: la, lon: lo, source: source,
                              arrivalAt: w.arrivalTimeUTC?.date.map { TripPlanLogic.rfc3339($0) }, arrivalSoc: w.arrivalSoC,
                              departureAt: w.departureTimeUTC?.date.map { TripPlanLogic.rfc3339($0) }, departureSoc: w.departureSoC,
                              distanceFromOriginM: w.distanceFromOriginMeters)
        }
    }

    /// Where a new stop goes: before the first stop that the road line reaches after the point (never before the origin, always before the destination).
    static func insertionIndex(stops: [WhatIfStop], point: RouteSnap.Coord, line: [RouteSnap.Coord]) -> Int {
        guard stops.count >= 2 else { return 1 }
        guard line.count >= 2 else { return stops.count - 1 }
        func vertex(_ lat: Double, _ lon: Double) -> Int {
            let p = RouteSnap.Point(lat: lat, lon: lon)
            return line.indices.min { a, b in
                RouteSnap.haversine(RouteSnap.Point(lat: line[a].lat, lon: line[a].lon), p) < RouteSnap.haversine(RouteSnap.Point(lat: line[b].lat, lon: line[b].lon), p)
            } ?? 0
        }
        let at = vertex(point.lat, point.lon)
        for i in 1..<stops.count where vertex(stops[i].lat, stops[i].lon) > at { return i }
        return stops.count - 1
    }

    /// The request for adding a stop at `point` (nil when the plan has no usable stops).
    static func addRequest(_ route: TripRoute, point: RouteSnap.Coord, line: [RouteSnap.Coord], target: Double?) -> WhatIfRequest? {
        let s = stops(route)
        guard s.count >= 2 else { return nil }
        let t = target.map { min(100, max(0, $0)) }
        return WhatIfRequest(stops: s, edit: WhatIfEdit(kind: "add", index: insertionIndex(stops: s, point: point, line: line), via: WhatIfPoint(lat: point.lat, lon: point.lon)),
                             targetArrivalSocPercent: t)
    }

    /// The request for moving one of the person's own stops to `point`; nil when the stop is not among the plan's (a stop is matched by place, within
    /// 300 m, because Rivian never sees our ids).
    static func moveRequest(_ route: TripRoute, via: PlanVia, to point: RouteSnap.Coord, target: Double?) -> WhatIfRequest? {
        let s = stops(route)
        let here = RouteSnap.Point(lat: via.lat, lon: via.lon)
        let candidates = s.indices.filter { s[$0].source == "via" }
        guard let i = candidates.min(by: { a, b in
            RouteSnap.haversine(RouteSnap.Point(lat: s[a].lat, lon: s[a].lon), here) < RouteSnap.haversine(RouteSnap.Point(lat: s[b].lat, lon: s[b].lon), here)
        }), RouteSnap.haversine(RouteSnap.Point(lat: s[i].lat, lon: s[i].lon), here) < 300 else { return nil }
        return WhatIfRequest(stops: s, edit: WhatIfEdit(kind: "move", index: i, via: WhatIfPoint(lat: point.lat, lon: point.lon)),
                             targetArrivalSocPercent: target.map { min(100, max(0, $0)) })
    }

    /// "+12 min", "−5 min", "+1 h 5 min" (nil when the answer has no time).
    static func signedDuration(_ sec: Double?) -> String? {
        guard let sec, sec.isFinite else { return nil }
        let minutes = Int((abs(sec) / 60).rounded())
        let body = minutes >= 60 ? "\(minutes / 60) h \(minutes % 60 == 0 ? "" : "\(minutes % 60) min")".trimmingCharacters(in: .whitespaces) : "\(minutes) min"
        return (sec < 0 ? "−" : "+") + body
    }

    /// The lines under a preview, in the order DA ruled: the change leads; then an optional clock time; then the charge as a change; then one-way warnings.
    static func lines(_ r: WhatIfResponse, metric: Bool, zone: TimeZone) -> [String] {
        var out: [String] = []
        var lead: [String] = []
        if let d = signedDuration(r.addedSec) { lead.append(d) }
        if let m = r.addedM, m.isFinite { lead.append((m < 0 ? "−" : "+") + TripPlanLogic.distance(meters: abs(m), metric: metric)) }
        if !lead.isEmpty { out.append(lead.joined(separator: " · ")) }
        if r.estimated == true { out.append(roughNote) }
        if let at = r.destination?.arrivalAt.flatMap({ JSON.parseDate($0) }) {
            var f = Date.FormatStyle(timeZone: zone).hour().minute()
            f.locale = .current
            out.append("About \(at.formatted(f)) at the destination (estimate)")
        }
        if let drop = r.nextCharge?.socDropPts, drop >= 1 {
            let target = r.nextCharge?.isDestination == true ? "the destination" : "the next charger"
            let pts = Int(drop.rounded())
            out.append("About \(pts) \(pts == 1 ? "point" : "points") lower at \(target)")
        }
        for w in r.warnings ?? [] {
            switch w {
            case "may_not_reach_next_charge": out.append("May not reach the next charger (estimate)")
            case "may_not_reach_destination": out.append("May not reach the destination (estimate)")
            default: break
            }
        }
        if !out.isEmpty { out.append(notice) }
        return out
    }
}
