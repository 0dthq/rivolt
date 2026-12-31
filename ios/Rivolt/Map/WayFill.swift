import Foundation

/// A hole the router could not close on one way of a there-and-back drive, filled along the road the other way took: it passes both ends,
/// travelling the opposite direction, with that stretch recorded (not itself filled in), and no longer than could be driven in the seconds
/// this way took across the hole. The web's map/wayFill.ts, and the limits its router's fill has (map/snap.ts).
extension RouteSnap {
    /// A road route much longer than the straight line across the hole went somewhere the truck may not have.
    static let maxFillRatio = 2.5
    static let fillSlackM = 200.0
    /// How far a drawn end of a hole may lie from the recorded position it stands for.
    private static let endNearM = 200.0
    /// How far the other way's line may pass from an end of the hole: two lanes of one road, and a matcher's slack.
    private static let nearM = 30.0

    private static func metres(_ a: Coord, _ b: Coord) -> Double {
        haversine(Point(lat: a.lat, lon: a.lon), Point(lat: b.lat, lon: b.lon))
    }

    private static func length(_ line: [Coord]) -> Double {
        zip(line, line.dropFirst()).reduce(0) { $0 + metres($1.0, $1.1) }
    }

    /// The recorded time across the hole between these two places, when the positions there have times. The pins' times are made up, so
    /// they are left out before cleaning: a pin on the first fix would otherwise be the one kept, and the fix's time lost with it.
    static func secondsAcross(_ recorded: [Point], from: Coord, to: Coord) -> Double? {
        let points = clean(recorded.filter { !$0.pin })
        return zip(points, points.dropFirst()).compactMap { a, z -> Double? in
            guard let t = a.t, let u = z.t, metres(Coord(lat: a.lat, lon: a.lon), from) <= endNearM,
                  metres(Coord(lat: z.lat, lon: z.lon), to) <= endNearM else { return nil }
            return u - t
        }.min()
    }

    /// Whether the truck could have driven a road of this length in the time recorded.
    private static func driveable(_ metresLong: Double, in seconds: Double?) -> Bool {
        guard let seconds else { return true }
        return metresLong <= maxSaneSpeedMps * seconds + fillSlackM
    }

    /// Whether the router's road across `gap` can be the one driven.
    static func explains(_ road: [Coord], _ gap: Gap, recorded: [Point]) -> Bool {
        let long = length(road)
        return long <= maxFillRatio * metres(gap.from, gap.to) + fillSlackM
            && driveable(long, in: secondsAcross(recorded, from: gap.from, to: gap.to))
    }

    /// One way's whole line, with which of its points the router guessed.
    private struct Track {
        var coords: [Coord] = []
        var bare: [Bool] = []
        var gaps: [Gap]

        init(_ d: Drawing) {
            gaps = d.gaps
            for run in d.runs {
                coords += run.coords
                bare += run.coords.indices.map { run.filled && $0 > 0 && $0 < run.coords.count - 1 }
            }
        }

        /// The places on the line passing within `nearM` of `p`: the segment each is on, and the nearest point of it.
        func places(_ p: Coord) -> [(seg: Int, at: Coord, off: Double)] {
            let k = cos(p.lat * .pi / 180)
            return zip(coords, coords.dropFirst()).enumerated().compactMap { seg, ends in
                let (a, b) = ends
                let dy = b.lat - a.lat, dx = (b.lon - a.lon) * k, l2 = dx * dx + dy * dy
                let t = l2 > 0 ? max(0, min(1, ((p.lat - a.lat) * dy + (p.lon - a.lon) * k * dx) / l2)) : 0
                let at = Coord(lat: a.lat + t * (b.lat - a.lat), lon: a.lon + t * (b.lon - a.lon))
                let off = RouteSnap.metres(p, at)
                return off <= RouteSnap.nearM ? (seg, at, off) : nil
            }
        }

        /// The vertex where one of this line's own holes begins.
        func start(of gap: Gap) -> Int? {
            coords.indices.min { RouteSnap.metres(coords[$0], gap.from) < RouteSnap.metres(coords[$1], gap.from) }
                .flatMap { RouteSnap.metres(coords[$0], gap.from) <= RouteSnap.tailToleranceM ? $0 : nil }
        }
    }

    /// The other way's line from beside `gap.to` to beside `gap.from`, turned round to run as the hole was driven; nil when it does not
    /// explain it.
    private static func road(across gap: Gap, on other: Track, seconds: Double?) -> [Coord]? {
        let chord = metres(gap.from, gap.to)
        var best: (road: [Coord], off: Double)?
        // Opposite directions: the other way reaches the hole's far end first.
        for a in other.places(gap.to) {
            for b in other.places(gap.from) where b.seg >= a.seg {
                var road = [a.at]
                // A place beside a vertex of the line is that vertex: not twice.
                for q in other.coords[(a.seg + 1)..<(b.seg + 1)] + [b.at] where metres(q, road[road.count - 1]) > 1 { road.append(q) }
                let off = a.off + b.off, long = length(road)
                if road.count < 2 || long > maxFillRatio * chord + fillSlackM || long < chord - 2 * nearM || !driveable(long, in: seconds) { continue }
                // Ground the router filled in on that way was not recorded either.
                if other.bare[a.seg...(b.seg + 1)].contains(true) { continue }
                // A hole of its own on the way: its chord is not a road.
                if other.gaps.contains(where: { g in other.start(of: g).map { $0 >= a.seg && $0 <= b.seg } ?? false }) { continue }
                if best.map({ off < $0.off }) ?? true { best = (road.reversed(), off) }
            }
        }
        return best?.road
    }

    /// The filled run, coloured from the speeds (and the other modes' values) either side of the hole, or from the one side there is.
    private static func borrowed(_ road: [Coord], after a: Run?, before z: Run?) -> Run {
        func end(_ r: Run?, last: Bool) -> Point? {
            guard let r, let i = last ? r.coords.indices.last : r.coords.indices.first else { return nil }
            func value(_ m: RouteGradient.Metric) -> Double? { r.extras[m].flatMap { $0.indices.contains(i) ? $0[i] : nil } }
            return Point(lat: 0, lon: 0, s: r.speeds.indices.contains(i) ? r.speeds[i] : nil, eff: value(.efficiency), elev: value(.elevation))
        }
        let from = end(a, last: true) ?? end(z, last: false), to = end(z, last: false) ?? from
        var run = filledRun(road, from: from?.s, to: to?.s, extras: (from, to))
            ?? Run(coords: road, speeds: road.map { _ in nil }, filled: true)
        run.way = a?.way ?? z?.way ?? ""
        return run
    }

    /// Where among a leg's runs the fill of `gap` belongs, so they stay in the order driven: between the two it joins, or beside the one there
    /// is (a hole next to a pin or a lone fix has a line on one side only).
    private static func place(of gap: Gap, in runs: [Run]) -> Int? {
        if runs.isEmpty { return 0 }
        let ends = runs.map { metres($0.coords[$0.coords.count - 1], gap.from) }, starts = runs.map { metres($0.coords[0], gap.to) }
        let both = (0..<max(0, runs.count - 1)).filter { ends[$0] <= tailToleranceM && starts[$0 + 1] <= tailToleranceM }
        if let k = both.min(by: { ends[$0] + starts[$0 + 1] < ends[$1] + starts[$1 + 1] }) { return k + 1 }
        if let k = ends.indices.min(by: { ends[$0] < ends[$1] }), ends[k] <= tailToleranceM { return k + 1 }
        if let k = starts.indices.min(by: { starts[$0] < starts[$1] }), starts[k] <= tailToleranceM { return k }
        return nil
    }

    /// `recorded`: each leg's own positions with their times, as matched.
    static func fillFromOtherWay(_ legs: [Drawing], recorded: [[Point]]) -> [Drawing] {
        let tracks = legs.map(Track.init)
        return legs.enumerated().map { n, leg in
            var done = leg
            for gap in leg.gaps {
                guard let k = place(of: gap, in: done.runs) else { continue }
                let seconds = secondsAcross(recorded.indices.contains(n) ? recorded[n] : [], from: gap.from, to: gap.to)
                for (m, other) in tracks.enumerated() where m != n {
                    guard let road = road(across: gap, on: other, seconds: seconds) else { continue }
                    let run = borrowed(road, after: k > 0 ? done.runs[k - 1] : nil, before: k < done.runs.count ? done.runs[k] : nil)
                    done.runs.insert(run, at: k)
                    done.routedGaps.append(road)
                    done.gaps.removeAll { $0 == gap }
                    break
                }
            }
            return done
        }
    }
}
