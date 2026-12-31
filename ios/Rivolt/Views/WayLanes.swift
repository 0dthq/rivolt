import SwiftUI

/// The there and back as two lanes, on the trip page's map and the share card: a port of the web's map/ways.ts. Each way's line is
/// smoothed and drawn to the right of its travel, easing to the stored points at its two ends, with arrows. All in screen points.
enum WayLanes {
    /// Widths, offsets, head size, the head's rim and the smoothing window, on the map (points) and on the share card (its pixels):
    /// the web's map/wayLook.json, which the tests hold these to.
    struct Look { let line, casing, offset, arrowLong, arrowWide, rim, round: CGFloat }
    static let map = Look(line: 4, casing: 6.4, offset: 3.25, arrowLong: 8, arrowWide: 6.4, rim: 1.2, round: 8)
    static let card = Look(line: 9, casing: 13, offset: 6.5, arrowLong: 17, arrowWide: 13.4, rim: 1.8, round: 14)
    /// How deep the head's notch is, as a part of its length.
    static let notch: CGFloat = 0.28

    /// How far along each way its three arrows sit, the same for both: the two run opposite ways, so one's land between the other's.
    static let arrowsAt: [CGFloat] = (0..<3).map { (CGFloat($0) + 0.35) / 3 }

    /// Which way each leg of a merged round trip goes, the web's `legWays`: there up to the leg that ends farthest from the start, back
    /// after it. The start is where the chain closes, the last leg's end. Empty when that can't be told: no end or start recorded, or the
    /// truck was back there partway through (two errands).
    static func legWays(start: (lat: Double, lon: Double), ends: [(lat: Double, lon: Double)]) -> [String] {
        func set(_ p: (lat: Double, lon: Double)) -> Bool { p.lat != 0 || p.lon != 0 }
        let home = ends.last.flatMap { set($0) ? $0 : nil } ?? start
        guard set(home), !ends.isEmpty else { return [] }
        let k = cos(home.lat * .pi / 180)
        let far = ends.map { set($0) ? hypot($0.lat - home.lat, ($0.lon - home.lon) * k) : 0 }
        if ends.dropLast().indices.contains(where: { set(ends[$0]) && far[$0] < 0.005 }) { return [] } // about 500 m
        let turn = far.firstIndex(of: far.max() ?? 0) ?? 0
        return ends.indices.map { $0 <= turn ? "out" : "back" }
    }

    private static func dist(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(b.x - a.x, b.y - a.y) }
    static func lengths(_ p: [CGPoint]) -> [CGFloat] {
        var s: [CGFloat] = [0]
        for i in p.indices.dropFirst() { s.append(s[i - 1] + dist(p[i - 1], p[i])) }
        return s
    }

    static func fromChord(_ p: CGPoint, _ a: CGPoint, _ b: CGPoint) -> CGFloat {
        let dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
        let t = l2 > 0 ? max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
        return dist(p, CGPoint(x: a.x + t * dx, y: a.y + t * dy))
    }

    private static func simplify(_ p: [CGPoint], _ tolerance: CGFloat) -> [CGPoint] {
        guard p.count > 2 else { return p }
        var keep = [Bool](repeating: false, count: p.count)
        keep[0] = true
        keep[p.count - 1] = true
        var spans = [(0, p.count - 1)]
        while let (a, b) = spans.popLast() {
            var at = a, far: CGFloat = 0
            for i in stride(from: a + 1, to: b, by: 1) {
                let d = fromChord(p[i], p[a], p[b])
                if d > far { far = d; at = i }
            }
            if far > tolerance { keep[at] = true; spans += [(a, at), (at, b)] }
        }
        return p.indices.filter { keep[$0] }.map { p[$0] }
    }

    private static let offRoad: CGFloat = 5

    /// A short turn right at a drive's end reads as a hook once there are two lanes. Between two drives the hook's end goes; a way's
    /// own first and last point stay, and the corner beside them goes instead. Only a few points off the line: more is a real road.
    private static func unhook(_ p: [CGPoint], reach: CGFloat, keepFirst: Bool, keepLast: Bool) -> [CGPoint] {
        var q = p
        func turn(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint) -> CGFloat {
            let d = atan2(c.y - b.y, c.x - b.x) - atan2(b.y - a.y, b.x - a.x)
            return abs(atan2(sin(d), cos(d)))
        }
        while q.count > 2, dist(q[0], q[1]) < reach, turn(q[0], q[1], q[2]) > 0.8,
              fromChord(q[keepFirst ? 1 : 0], q[keepFirst ? 0 : 1], q[2]) < offRoad { q.remove(at: keepFirst ? 1 : 0) }
        while q.count > 2, dist(q[q.count - 1], q[q.count - 2]) < reach, turn(q[q.count - 3], q[q.count - 2], q[q.count - 1]) > 0.8,
              fromChord(q[q.count - (keepLast ? 2 : 1)], q[q.count - (keepLast ? 1 : 2)], q[q.count - 3]) < offRoad {
            q.remove(at: keepLast ? q.count - 2 : q.count - 1)
        }
        return q
    }

    /// Points every `step` within `reach` of each vertex, where a lane bends or eases in; the straight middle of a long segment needs
    /// none, so the work does not grow with the zoom. `at` says where each vertex landed.
    private static func densify(_ p: [CGPoint], step: CGFloat, reach: CGFloat) -> (points: [CGPoint], at: [Int]) {
        guard let first = p.first else { return ([], []) }
        var points = [first], at = [0]
        for i in p.indices.dropFirst() {
            let a = p[i - 1], b = p[i], len = dist(a, b)
            func to(_ d: CGFloat) { points.append(len > 0 ? CGPoint(x: a.x + (b.x - a.x) * d / len, y: a.y + (b.y - a.y) * d / len) : b) }
            func run(_ from: CGFloat, _ until: CGFloat) {
                let n = max(1, Int(((until - from) / step).rounded(.up)))
                for k in 1...n { to(from + (until - from) * CGFloat(k) / CGFloat(n)) }
            }
            if len <= 2 * reach { run(0, len) } else { run(0, reach); to(len - reach); run(len - reach, len) }
            at.append(points.count - 1)
        }
        return (points, at)
    }

    /// Each point averaged with what is up to `window` of line either side of it: corners and short zigzags turn into curves. The
    /// window closes at the two ends, so they stay where they are.
    private static func smooth(_ p: [CGPoint], window: CGFloat) -> [CGPoint] {
        guard p.count > 2 else { return p }
        let pts = densify(p, step: 2, reach: 2 * window).points, s = lengths(pts), total = s[s.count - 1]
        var sum = [CGPoint.zero]
        for q in pts { sum.append(CGPoint(x: sum[sum.count - 1].x + q.x, y: sum[sum.count - 1].y + q.y)) }
        var lo = 0, hi = 0
        return pts.indices.map { i in
            let w = min(window, s[i], total - s[i])
            if w < 0.01 { return pts[i] }
            while s[lo] < s[i] - w { lo += 1 }
            while lo > 0, s[lo - 1] >= s[i] - w { lo -= 1 }
            hi = max(hi, i)
            while hi > i, s[hi] > s[i] + w { hi -= 1 }
            while hi + 1 < pts.count, s[hi + 1] <= s[i] + w { hi += 1 }
            let n = min(i - lo, hi - i), count = CGFloat(2 * n + 1)
            return CGPoint(x: (sum[i + n + 1].x - sum[i - n].x) / count, y: (sum[i + n + 1].y - sum[i - n].y) / count)
        }
    }

    private static func cross(_ a: CGPoint, _ b: CGPoint, _ c: CGPoint, _ d: CGPoint) -> CGPoint? {
        let rx = b.x - a.x, ry = b.y - a.y, sx = d.x - c.x, sy = d.y - c.y, den = rx * sy - ry * sx
        guard den != 0 else { return nil }
        let t = ((c.x - a.x) * sy - (c.y - a.y) * sx) / den, u = ((c.x - a.x) * ry - (c.y - a.y) * rx) / den
        return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? CGPoint(x: a.x + t * rx, y: a.y + t * ry) : nil
    }

    /// The inner side of a tight bend folds over itself: cut the little loops out, those under 64 round.
    private static func unloop(_ p: [CGPoint]) -> [CGPoint] {
        var q = p, i = 0
        while i < q.count - 3 {
            var run: CGFloat = 0, found: (Int, CGPoint)?
            var j = i + 2
            while j < q.count - 1 {
                run += dist(q[j - 1], q[j])
                if run > 64 { break }
                if let c = cross(q[i], q[i + 1], q[j], q[j + 1]) { found = (j, c) }
                j += 1
            }
            if let (to, c) = found { q.replaceSubrange((i + 1)...to, with: [c]) }
            i += 1
        }
        return q
    }

    /// A turn narrower than the two lanes leaves the inner one running into it and back over itself, a short stick. It turns where its
    /// two halves are still a line's width apart instead. Lanes lie right of their travel, so a road really driven in and out has its
    /// halves apart already. One pass: a long raw trace has many turns.
    private static func untail(_ p: [CGPoint], width: CGFloat = map.line, least: CGFloat = 6, most: CGFloat = 32) -> [CGPoint] {
        guard p.count > 2 else { return p }
        let s = lengths(p), total = s[s.count - 1]
        func at(_ d: CGFloat) -> CGPoint {
            var k = 1, high = p.count - 1
            while k < high { let mid = (k + high) / 2; if s[mid] < d { k = mid + 1 } else { high = mid } }
            let t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0
            return CGPoint(x: p[k - 1].x + (p[k].x - p[k - 1].x) * t, y: p[k - 1].y + (p[k].y - p[k - 1].y) * t)
        }
        func thin(_ m: CGFloat, _ d: CGFloat) -> Bool { m - d >= 0 && m + d <= total && dist(at(m - d), at(m + d)) < width }
        var out: [CGPoint] = []
        var next = 0
        var done: CGFloat = 0 // the first point not yet copied, and how far along the last cut reaches
        for k in 1..<(p.count - 1) {
            if s[k] <= done || !thin(s[k], least) { continue }
            var d = least
            while d < most, thin(s[k], d + 1) { d += 1 }
            if d >= most || s[k] - d < done { continue } // halves that stay together are one road both sides of a long turn, not a stick
            while next < p.count, s[next] < s[k] - d { out.append(p[next]); next += 1 }
            done = s[k] + d
            out += [at(s[k] - d), at(done)]
            while next < p.count, s[next] <= done { next += 1 }
        }
        return next > 0 ? out + p[next...] : p
    }

    /// Each leg moved `look.offset` to the right of its travel, easing to nothing over the first and last `taper` of its way. Legs of
    /// one way that meet (their ends within `join`) are offset as one line. A leg that is neither way keeps its own line.
    static func lanes(_ legs: [(way: String, points: [CGPoint])], look: Look, taper: CGFloat, join: CGFloat) -> [[CGPoint]] {
        var out = legs.map(\.points)
        for way in ["out", "back"] {
            var chains: [[Int]] = []
            for (i, leg) in legs.enumerated() where leg.way == way && leg.points.count > 1 {
                if let last = chains.last?.last, dist(legs[last].points[legs[last].points.count - 1], leg.points[0]) <= join {
                    chains[chains.count - 1].append(i)
                } else {
                    chains.append([i])
                }
            }
            let built = chains.map { chain -> (points: [CGPoint], starts: [Int]) in
                var p: [CGPoint] = [], starts: [Int] = []
                for i in chain {
                    var q = smooth(unhook(simplify(legs[i].points, 1.2), reach: taper * 0.7, keepFirst: i == chain.first, keepLast: i == chain.last),
                                   window: look.round)
                    let shared = !p.isEmpty && dist(p[p.count - 1], q[0]) < 0.5
                    if shared { q.removeFirst() }
                    starts.append(shared ? p.count - 1 : p.count)
                    p += q
                }
                let dense = densify(p, step: 4, reach: max(32, taper + 4))
                return (dense.points, starts.map { dense.at[$0] })
            }
            let total = built.reduce(0) { $0 + (lengths($1.points).last ?? 0) }
            var before: CGFloat = 0
            for (chain, b) in zip(chains, built) {
                let p = b.points, s = lengths(p)
                guard p.count > 1 else { continue }
                func normal(_ k: Int) -> CGPoint {
                    let i = max(0, min(p.count - 2, k)), d = max(dist(p[i], p[i + 1]), 1e-6)
                    return CGPoint(x: -(p[i + 1].y - p[i].y) / d, y: (p[i + 1].x - p[i].x) / d)
                }
                let moved: [CGPoint] = p.indices.map { k in
                    // The normal over a few points each side, so a wiggle in the road does not fold the lane.
                    let n = [normal(k - 2), normal(k - 1), normal(k), normal(k + 1)], here = normal(k)
                    var x = n.reduce(0) { $0 + $1.x }, y = n.reduce(0) { $0 + $1.y }
                    let m = hypot(x, y)
                    if m < 0.4 { x = here.x; y = here.y } else { x /= m; y /= m }
                    let miter = min(1.5, 1 / max(0.3, x * here.x + y * here.y))
                    let at = before + s[k], t = max(0, min(1, at / taper, (total - at) / taper))
                    let o = look.offset * miter * t * t * (3 - 2 * t)
                    return CGPoint(x: p[k].x + x * o, y: p[k].y + y * o)
                }
                for (n, i) in chain.enumerated() {
                    let end = n + 1 < b.starts.count ? b.starts[n + 1] + 1 : moved.count
                    let own = unloop(Array(moved[b.starts[n]..<end]))
                    out[i] = look.offset != 0 ? untail(own) : own // one line alone has no second half to fold onto
                }
                before += s[s.count - 1]
            }
        }
        return out
    }

    static func path(_ points: [CGPoint]) -> Path {
        var line = Path()
        for (i, q) in points.enumerated() { if i == 0 { line.move(to: q) } else { line.addLine(to: q) } }
        return line
    }

    /// Where arrows go on one way's lines, `fractions` of the way along, and the heading there (radians, y down). The heading is
    /// taken over a longer stretch than the arrow sits on, so a zigzag under it does not turn it sideways. An arrow that would
    /// come within `clear` of a mark slides along the line to the nearest free spot.
    static func arrowPlaces(_ paths: [[CGPoint]], at fractions: [CGFloat] = arrowsAt,
                            avoid: [(at: CGPoint, clear: CGFloat)] = []) -> [(at: CGPoint, angle: CGFloat)] {
        let steps = paths.flatMap { p in zip(p, p.dropFirst()).map { ($0, $1, dist($0, $1)) } }.filter { $0.2 > 0 }
        let total = steps.reduce(0) { $0 + $1.2 }
        guard total > 0 else { return [] }
        func point(_ d: CGFloat) -> (at: CGPoint, angle: CGFloat) {
            var left = min(max(d, 0), total)
            for (a, b, len) in steps {
                if left > len { left -= len; continue }
                return (CGPoint(x: a.x + (b.x - a.x) / len * left, y: a.y + (b.y - a.y) / len * left), atan2(b.y - a.y, b.x - a.x))
            }
            let (a, b, _) = steps[steps.count - 1]
            return (b, atan2(b.y - a.y, b.x - a.x))
        }
        func free(_ d: CGFloat) -> Bool {
            let p = point(d).at
            return avoid.allSatisfy { dist(p, $0.at) >= $0.clear }
        }
        return fractions.map { wanted in
            var f = wanted
            // A step of 2 points either way; where the whole line is under marks it stays put.
            for k in 0...Int(total / 4) {
                let off = CGFloat(k) * 2 / total
                if wanted + off < 1, free(total * (wanted + off)) { f = wanted + off; break }
                if wanted - off > 0, free(total * (wanted - off)) { f = wanted - off; break }
            }
            let here = point(total * f), from = point(total * (f - span)).at, to = point(total * (f + span)).at
            // A way that turns back on itself has no chord to read: keep the line's own heading.
            let angle = dist(from, to) > total * span * 0.2 ? atan2(to.y - from.y, to.x - from.x) : here.angle
            return (here.at, angle)
        }
    }
    private static let span: CGFloat = 0.06

    /// The notched arrowhead at `c`, pointing along `angle`.
    static func head(at c: CGPoint, angle: CGFloat, look: Look) -> Path {
        let ux = cos(angle), uy = sin(angle)
        func p(_ along: CGFloat, _ across: CGFloat) -> CGPoint { CGPoint(x: c.x + ux * along - uy * across, y: c.y + uy * along + ux * across) }
        let half = look.arrowLong / 2, side = look.arrowWide / 2
        var path = Path()
        path.move(to: p(half, 0))
        path.addLine(to: p(-half, side))
        path.addLine(to: p(look.arrowLong * notch - half, 0))
        path.addLine(to: p(-half, -side))
        path.closeSubpath()
        return path
    }

    /// The card's arrows over its lanes: white heads, each with a rim in its line's colour.
    static func drawArrows(_ ctx: GraphicsContext, _ lanes: [[CGPoint]], tags: [String], theme: ReceiptTheme = .light) {
        for way in ["out", "back"] {
            guard let color = TripReceiptCanvas.wayColor(way, theme) else { continue }
            for arrow in arrowPlaces(zip(lanes, tags).filter { $0.1 == way }.map(\.0)) {
                let h = head(at: arrow.at, angle: arrow.angle, look: card)
                ctx.stroke(h, with: .color(color), style: StrokeStyle(lineWidth: 2 * card.rim, lineJoin: .round))
                ctx.fill(h, with: .color(.white))
            }
        }
    }

    /// The card's lanes for its segments, already in the card's pixels; a segment past the last tag is neither way.
    static func cardLanes(_ lines: [[CGPoint]], tags: [String]) -> [[CGPoint]] {
        lanes(lines.enumerated().map { (way: $0.offset < tags.count ? tags[$0.offset] : "", points: $0.element) }, look: card, taper: 40, join: 3)
    }
}
