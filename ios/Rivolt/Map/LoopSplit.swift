import Foundation

/// A single drive that ends where it began has a way there and a way back, though nothing was parked between them (a school run). This says
/// where it turned, so the drive map can draw it like a merged round trip. A port of the web's map/loopSplit.ts.
enum LoopSplit {
    /// Ends this near its start (the server's home radius, what a round trip is judged by).
    static let endM = 250.0
    /// And is longer than a mile.
    static let minM = 1609.0
    /// The track is read at places at least this far apart, so fixes wandering about a stopped truck are one place,
    static let step = 20.0
    /// and each cell this size counts once, however often it is passed.
    static let cell = 12.0
    /// The way back is on the same road within this distance, running the other way.
    static let near = 30.0
    /// With less road than this driven both ways it is a loop: one line, not two lanes.
    static let sharedM = 400.0
    /// Points this near the farthest one (or 3 % of it) all count as where it may have turned.
    static let apexM = 150.0

    /// `turn` is the index of the point the way back starts from; nil for a loop with no road shared.
    struct Split: Equatable { let turn: Int? }

    private struct Cell: Hashable { let x: Int, y: Int }

    /// Nil when the drive is not one to draw as there and back.
    static func split(_ points: [RouteSnap.Coord]) -> Split? {
        let at = points.indices.filter { points[$0].lat.isFinite && points[$0].lon.isFinite && (points[$0].lat != 0 || points[$0].lon != 0) }
        guard at.count >= 3 else { return nil }
        let home = points[at[0]]
        let kx = cos(home.lat * .pi / 180) * 111_195
        let xy = at.map { (x: (points[$0].lon - home.lon) * kx, y: (points[$0].lat - home.lat) * 111_195) }
        guard hypot(xy[xy.count - 1].x, xy[xy.count - 1].y) <= endM else { return nil }

        // The track as places `step` apart, each with the road it adds; `seen[r]` is the last place when recorded point r was reached.
        var q: [(x: Double, y: Double, m: Double)] = [(0, 0, 0)]
        var seen = [0]
        var visited: Set<Cell> = []
        var length = 0.0
        for i in 1..<xy.count {
            let a = xy[i - 1], b = xy[i], d = hypot(b.x - a.x, b.y - a.y)
            length += d
            let n = max(1, Int((d / 5).rounded(.up)))
            for k in 1...n {
                let x = a.x + (b.x - a.x) * Double(k) / Double(n), y = a.y + (b.y - a.y) * Double(k) / Double(n)
                let m = hypot(x - q[q.count - 1].x, y - q[q.count - 1].y)
                if m < step { continue }
                let c = Cell(x: Int((x / cell).rounded(.down)), y: Int((y / cell).rounded(.down)))
                q.append((x, y, visited.insert(c).inserted ? m : 0))
            }
            seen.append(q.count - 1)
        }
        let far = xy.reduce(0) { max($0, hypot($1.x, $1.y)) }
        guard length > minM, far > endM else { return nil }

        // For each place, the last later place on the same road running the other way: a turn between the two has that road on both its halves.
        let head: [(x: Double, y: Double)] = q.indices.map { k in
            let a = q[max(0, k - 1)], b = q[min(q.count - 1, k + 1)], d = hypot(b.x - a.x, b.y - a.y)
            return d > 0 ? ((b.x - a.x) / d, (b.y - a.y) / d) : (0, 0)
        }
        func block(_ x: Double, _ y: Double) -> Cell { Cell(x: Int((x / near).rounded(.down)), y: Int((y / near).rounded(.down))) }
        var cells: [Cell: [Int]] = [:]
        for (k, p) in q.enumerated() { cells[block(p.x, p.y), default: []].append(k) }
        var change = [Double](repeating: 0, count: q.count + 1)
        for (k, p) in q.enumerated() {
            var last = -1
            for dx in [-1.0, 0, 1] {
                for dy in [-1.0, 0, 1] {
                    for j in cells[block(p.x + dx * near, p.y + dy * near)] ?? []
                    where j > last && j > k && hypot(q[j].x - p.x, q[j].y - p.y) <= near && head[j].x * head[k].x + head[j].y * head[k].y < -0.7 {
                        last = j
                    }
                }
            }
            if last > k + 1 { change[k + 1] += p.m; change[last] -= p.m }
        }
        var shared: [Double] = [] // metres of road on both halves, for a turn at each place
        var sum = 0.0
        for c in change { sum += c; shared.append(sum) }

        // The turn is the recorded point farthest from the start; of several about as far, the one with the most road on both halves.
        let reach = far - max(apexM, far * 0.03)
        var turn = -1, best = -1.0, dist = -1.0
        for r in 1..<(xy.count - 1) {
            let d = hypot(xy[r].x, xy[r].y), road = shared[seen[r]]
            if d >= reach && (road > best || (road == best && d > dist)) { (turn, best, dist) = (r, road, d) }
        }
        guard turn >= 0 else { return nil }
        return Split(turn: best >= sharedM ? at[turn] : nil)
    }
}

extension RouteSnap {
    /// The drive's path in its parts when it is one to draw as there and back: two, the turning point in both, or the whole as one for a
    /// loop with no road shared. Nil for any other drive. Judged on the line as drawn, the parked pins with it.
    static func loopParts(_ path: Path) -> [Path]? {
        guard let split = LoopSplit.split(path.points.map { Coord(lat: $0.lat, lon: $0.lon) }) else { return nil }
        guard let turn = split.turn else { return [path] }
        return [Path(points: Array(path.points[...turn]), start: path.start, end: nil, sameSpot: false),
                Path(points: Array(path.points[turn...]), start: nil, end: path.end, sameSpot: false)]
    }

    /// Whether nothing was recorded over some ground on one side of the turning point: the halves are then left apart.
    private static func holeAtTurn(_ halves: [Path]) -> Bool {
        func hole(_ a: Point, _ b: Point) -> Bool {
            let apart = haversine(a, b), waited = (b.t ?? 0) - (a.t ?? 0)
            return apart >= gapDistM || (waited >= gapTimeS && apart > joinToleranceM)
        }
        let out = halves[0].points, back = halves[1].points
        return out.count > 1 && hole(out[out.count - 2], out[out.count - 1]) || back.count > 1 && hole(back[0], back[1])
    }

    /// The parts' drawings as the map draws a round trip: lanes with arrows, no stop and no label where it turned.
    static func loopDrawing(_ parts: [Drawing], of path: Path, halves: [Path]) -> Drawing? {
        var parts = parts
        // Each half is matched to roads on its own: the second starts where the first one ends.
        if parts.count == 2, !holeAtTurn(halves) { parts[1].join(after: parts[0]) }
        let tagged = parts.enumerated().map { i, part in
            var part = part
            let way = i == 0 ? "out" : "back"
            for j in part.pieces.indices { part.pieces[j].way = way }
            for j in part.runs.indices { part.runs[j].way = way }
            return part
        }
        guard var d = merge(tagged) else { return nil }
        d.laned = true
        d.oneWay = parts.count == 1
        d.start = path.start
        d.end = path.end
        return d
    }
}

private extension RouteSnap.Drawing {
    /// Closes the small step a matcher leaves where the halves meet. Halves further apart than that have a stretch nobody drove a line
    /// over, a hole at the turn, and keep it.
    mutating func join(after first: RouteSnap.Drawing) {
        func meets(_ a: RouteSnap.Coord, _ b: RouteSnap.Coord) -> Bool {
            RouteSnap.haversine(RouteSnap.Point(lat: a.lat, lon: a.lon), RouteSnap.Point(lat: b.lat, lon: b.lon)) <= RouteSnap.tailToleranceM
        }
        if let end = first.pieces.last?.coords.last, let p = pieces.first, let head = p.coords.first, head != end, meets(end, head) {
            pieces[0] = RouteSnap.Piece(coords: [end] + p.coords, speed: p.speed, way: p.way)
        }
        if let end = first.runs.last?.coords.last, let r = runs.first, let head = r.coords.first, head != end, meets(end, head) {
            runs[0] = RouteSnap.Run(coords: [end] + r.coords, speeds: [r.speeds.first ?? nil] + r.speeds, filled: r.filled, way: r.way,
                                    extras: r.extras.mapValues { [$0.first ?? nil] + $0 })
        }
    }
}
