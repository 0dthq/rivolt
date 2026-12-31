import CoreLocation
import UIKit

/// A round trip's drive map drawn as two lanes (`WayLanes`, the web's map/ways.ts): each leg's line sits to the right of its own travel,
/// with arrowheads saying which way it runs. Only the geometry moves; the colours stay the drive's.
enum RouteLanes {
    struct Arrow { let at: RouteSnap.Coord; let way: String; /// Degrees clockwise from east.
        let turn: Double }

    struct Laid {
        /// The lines to draw, one for each of the drawing's runs and pieces, in their order.
        var runs: [[RouteSnap.Coord]]
        var pieces: [[RouteSnap.Coord]]
        var arrows: [Arrow]
        /// Each of the drawing's unfilled gaps, in their order: on a round trip, part of its way's line, so in that way's lane.
        var gaps: [[RouteSnap.Coord]] = []
        /// Where each of the drawing's labels ("Parked 13 min") is drawn: the text's top left corner, in points from the label's own point.
        var tags: [CGVector] = []
        /// Each label's whole box, outline included, from its own point: what else is placed on the map keeps off it.
        var tagBoxes: [CGRect] = []
    }

    /// Where the arrows go: the web's `placeArrows` (map/ways.ts). Two or three on each way, only where the lane runs straight for a
    /// stretch (the head points along it), none within `clear` of a mark or of the way's ends, never two close together, and none on or
    /// beside a `faded` stretch of either way: what is not known to be driven points nowhere.
    static func arrows(_ lanes: [(way: String, points: [CGPoint])], avoid: [CGPoint], window: CGFloat = 24, clear: CGFloat = 28,
                       faded: [(CGPoint, CGPoint)] = []) -> [(way: String, at: CGPoint, angle: CGFloat)] {
        func apart(_ a: CGPoint, _ b: CGPoint) -> CGFloat { hypot(a.x - b.x, a.y - b.y) }
        let ways = ["out", "back"].compactMap { way -> (way: String, p: [CGPoint], s: [CGFloat], breaks: [(CGFloat, CGFloat)])? in
            var p: [CGPoint] = [], joins: [Int] = []
            for line in lanes where line.way == way {
                // Where one line does not reach the next, nothing is drawn: no arrow goes on that join.
                if let end = p.last, let start = line.points.first, apart(end, start) > 1 { joins.append(p.count) }
                p += line.points
            }
            guard p.count >= 2 else { return nil }
            let s = WayLanes.lengths(p)
            return (way, p, s, joins.map { (s[$0 - 1], s[$0]) })
        }
        guard let shortest = ways.map({ $0.s[$0.s.count - 1] }).min() else { return [] }
        // The shorter way decides how many, so both carry the same number.
        let n = shortest > 240 ? 3 : 2
        var found: [(way: String, at: CGPoint, angle: CGFloat)] = []
        for (way, p, s, breaks) in ways {
            let total = s[s.count - 1]
            func at(_ d: CGFloat) -> CGPoint {
                var k = 1, high = p.count - 1
                while k < high { let mid = (k + high) / 2; if s[mid] < d { k = mid + 1 } else { high = mid } }
                let t = s[k] > s[k - 1] ? (d - s[k - 1]) / (s[k] - s[k - 1]) : 0
                return CGPoint(x: p[k - 1].x + (p[k].x - p[k - 1].x) * t, y: p[k - 1].y + (p[k].y - p[k - 1].y) * t)
            }
            struct Spot { let d: CGFloat, at: CGPoint, angle: CGFloat, room: CGFloat, price: CGFloat }
            // The places that are straight over `w` and `keep` from a stop or an end of the line.
            func places(_ w: CGFloat, _ keep: CGFloat, _ bend: CGFloat, price: CGFloat) -> [Spot] {
                var out: [Spot] = []
                let first = max(w / 2, keep)
                guard total - first >= first else { return [] }
                for d in stride(from: first, through: total - first, by: max(3, total / 4000)) {
                    if breaks.contains(where: { d - w / 2 < $0.1 && d + w / 2 > $0.0 }) { continue }
                    let a = at(d - w / 2), b = at(d + w / 2), mid = at(d)
                    if apart(a, b) < w * 0.95 { continue }
                    if stride(from: d - w / 2, through: d + w / 2, by: 3).contains(where: { WayLanes.fromChord(at($0), a, b) > bend }) { continue }
                    if ([p[0], p[p.count - 1]] + avoid).contains(where: { apart(mid, $0) < keep }) { continue }
                    if faded.contains(where: { WayLanes.fromChord(mid, $0.0, $0.1) < WayLanes.map.arrowLong }) { continue }
                    // How far the same heading holds around it, up to 40 each way: a long straight is the better place.
                    var room: CGFloat = 0
                    while room < 40, d - room - 4 >= 0, d + room + 4 <= total, WayLanes.fromChord(mid, at(d - room - 4), at(d + room + 4)) <= 2 { room += 4 }
                    out.append(Spot(d: d, at: mid, angle: atan2(b.y - a.y, b.x - a.x), room: room, price: price))
                }
                return out
            }
            // A short straight nearer to a stop or an end counts too, at a price: a stretch with no long one does not go without.
            let spots = places(window, clear, 1.6, price: 0) + (total > 4 * clear ? places(window * 0.75, clear / 2, 2, price: 24) : [])
            for i in 0..<n {
                // Spread by distance along the lane, the same way along each: travelling against each other, one lane's arrows
                // then land between the other's.
                let want = (CGFloat(i) + 0.35) / CGFloat(n) * total
                func score(_ c: Spot) -> CGFloat { abs(c.d - want) - c.room * 0.5 + c.price }
                let best = spots.filter { c in abs(c.d - want) <= total / CGFloat(2 * n) && found.allSatisfy { apart($0.at, c.at) >= 24 } }
                    .min { score($0) < score($1) }
                if let best { found.append((way, best.at, best.angle)) }
            }
        }
        return found
    }

    /// The places a label is tried in, the web's order (map/pills.ts `placeClearPill`): right of its dot, left, above, below, the corners.
    static let anchors = ["left", "right", "bottom", "top", "bottom-left", "bottom-right", "top-left", "top-right"]

    /// How far the label's frame stands from its dot by `anchor`: 16 pt beside it, 18 above or below, 12 both ways at a corner.
    private static func gap(_ anchor: String, extra: CGFloat) -> CGVector {
        let dx: CGFloat = anchor.hasSuffix("left") ? 1 : anchor.hasSuffix("right") ? -1 : 0
        let dy: CGFloat = anchor.hasPrefix("top") ? 1 : anchor.hasPrefix("bottom") ? -1 : 0
        let corner = dx != 0 && dy != 0
        return CGVector(dx: dx * ((corner ? 12 : 16) + extra), dy: dy * ((corner ? 12 : 18) + extra))
    }

    /// The outline MapLibre draws round a label's text.
    static let halo: CGFloat = 2

    /// The label's frame, outline included, when it hangs from `p` by `anchor`.
    static func frame(_ anchor: String, at p: CGPoint, width w: CGFloat, height h: CGFloat = 18, extra: CGFloat = 0) -> CGRect {
        let g = gap(anchor, extra: extra)
        let x = g.dx > 0 ? p.x + g.dx : g.dx < 0 ? p.x + g.dx - w : p.x - w / 2
        let y = g.dy > 0 ? p.y + g.dy : g.dy < 0 ? p.y + g.dy - h : p.y - h / 2
        return CGRect(x: x, y: y, width: w, height: h)
    }

    /// For each label the first place with no line under it, else the one covering the least of the line; never over a dot or another label,
    /// and inside `view` when one is given.
    static func places(_ labels: [(at: CGPoint, width: CGFloat)], dots: [CGPoint], lines: [[CGPoint]], view: CGRect?) -> [(anchor: String, frame: CGRect)] {
        var taken = dots.map { CGRect(x: $0.x - 11, y: $0.y - 11, width: 22, height: 22) }
        func covered(_ r: CGRect) -> Int {
            // Half a lane's painted width and 3 pt of air.
            let r = r.insetBy(dx: -(WayLanes.map.casing / 2 + 3), dy: -(WayLanes.map.casing / 2 + 3))
            var n = 0
            for line in lines {
                for (a, b) in zip(line, line.dropFirst()) {
                    let steps = max(1, Int(hypot(b.x - a.x, b.y - a.y) / 4))
                    for k in 0..<steps where r.contains(CGPoint(x: a.x + (b.x - a.x) * CGFloat(k) / CGFloat(steps), y: a.y + (b.y - a.y) * CGFloat(k) / CGFloat(steps))) {
                        n += 1
                    }
                }
            }
            return n
        }
        return labels.map { label in
            // Nearest first: where the line runs close round a dot (a route's far end on the small map) the eight places can all be on it.
            let all = [0, 12, 24, 36].flatMap { extra -> [(anchor: String, frame: CGRect)] in
                var ring = anchors.map { (anchor: $0, frame: frame($0, at: label.at, width: label.width, extra: extra)) }
                // Near an edge a place may not fit where it is: then the same places slid into the view.
                if let room = view?.insetBy(dx: 4, dy: 4) {
                    ring += ring.map { c in
                        var r = c.frame
                        r.origin.x = max(room.minX, min(r.minX, room.maxX - r.width))
                        r.origin.y = max(room.minY, min(r.minY, room.maxY - r.height))
                        return (anchor: c.anchor, frame: r)
                    }
                }
                return ring
            }
            let inside = all.filter { view?.insetBy(dx: 4, dy: 4).contains($0.frame) ?? true }
            let free = (inside.isEmpty ? all : inside).filter { c in !taken.contains { $0.intersects(c.frame) } }
            // `min` keeps the first of equals, so the order above decides between two clear places.
            let best = (free.isEmpty ? all : free).map { (place: $0, under: covered($0.frame)) }.min { $0.under < $1.under }!.place
            taken.append(best.frame)
            return best
        }
    }

    /// The drawing's lines as they are (a single drive).
    static func flat(_ d: RouteSnap.Drawing) -> Laid { Laid(runs: d.runs.map(\.coords), pieces: d.pieces.map(\.coords), arrows: [], gaps: d.gaps.map { [$0.from, $0.to] }) }

    /// Lanes are worked out in the map's own points at `zoom`, so they are laid again when the zoom changes.
    static func lay(_ d: RouteSnap.Drawing, zoom: Double, view: (RouteSnap.Coord, RouteSnap.Coord)? = nil) -> Laid {
        guard d.laned else { return flat(d) }
        // The whole world in points at this zoom (512 pt tiles), web Mercator.
        let world = 512 * pow(2, zoom)
        func point(_ c: RouteSnap.Coord) -> CGPoint {
            let lat = c.lat * .pi / 180
            return CGPoint(x: (c.lon + 180) / 360 * world, y: (0.5 - log(tan(.pi / 4 + lat / 2)) / (2 * .pi)) * world)
        }
        func back(_ q: CGPoint) -> RouteSnap.Coord {
            RouteSnap.Coord(lat: (2 * atan(exp((0.5 - q.y / world) * 2 * .pi)) - .pi / 2) * 180 / .pi, lon: q.x / world * 360 - 180)
        }
        let lats = d.allCoords.map(\.lat)
        let metersPerPoint = 40_075_017 * cos(lats.reduce(0, +) / Double(max(lats.count, 1)) * .pi / 180) / world
        // Two stretches meet when one ends within 100 m of where the next starts.
        // The lines come in the order driven (`RouteSnap.snap`, leg after leg) and are never sorted: each is joined only to the one before.
        let map = WayLanes.map
        // One line alone stays on its road.
        let look = d.oneWay ? WayLanes.Look(line: map.line, casing: map.casing, offset: 0, arrowLong: map.arrowLong, arrowWide: map.arrowWide,
                                           rim: map.rim, round: map.round) : map
        func lanes(_ lines: [(way: String, points: [CGPoint])]) -> [[CGPoint]] {
            WayLanes.lanes(lines, look: look, taper: 28, join: 100 / metersPerPoint)
        }
        // A gap goes into its way's line between the two stretches it parts, as the web's track holds it, and comes out in the same lane.
        func laned(_ lines: [(way: String, coords: [RouteSnap.Coord])]) -> (lines: [[CGPoint]], gaps: [[CGPoint]]) {
            /// The line whose end (`end`) is nearest `c`, if near enough to be the one the gap broke off.
            func nearest(_ c: RouteSnap.Coord, _ end: ([RouteSnap.Coord]) -> RouteSnap.Coord?, in lines: [[RouteSnap.Coord]]) -> Int? {
                let apart = lines.map { end($0).map { RouteSnap.haversine(RouteSnap.Point(lat: $0.lat, lon: $0.lon), RouteSnap.Point(lat: c.lat, lon: c.lon)) } ?? .infinity }
                return apart.indices.min { apart[$0] < apart[$1] }.flatMap { apart[$0] <= RouteSnap.tailToleranceM ? $0 : nil }
            }
            var all = lines.map { (way: $0.way, points: $0.coords.map(point), gap: Int?.none) }
            var ends = lines.map(\.coords)
            for (j, gap) in d.gaps.enumerated() {
                let after = nearest(gap.from, \.last, in: ends)
                let before = nearest(gap.to, \.first, in: ends)
                guard let at = after.map({ $0 + 1 }) ?? before else { continue }
                // From where the one line stops to where the next starts, so the three join.
                let c = [after.flatMap { ends[$0].last } ?? gap.from, before.flatMap { ends[$0].first } ?? gap.to]
                all.insert((way: all[after ?? at].way, points: c.map(point), gap: j), at: at)
                ends.insert(c, at: at)
            }
            let moved = lanes(all.map { (way: $0.way, points: $0.points) })
            var gaps = d.gaps.map { [point($0.from), point($0.to)] }
            for (line, m) in zip(all, moved) { if let j = line.gap { gaps[j] = m } }
            return (zip(all, moved).filter { $0.0.gap == nil }.map(\.1), gaps)
        }
        let (runs, runGaps) = laned(d.runs.map { (way: $0.way, coords: $0.coords) })
        let (pieces, pieceGaps) = laned(d.pieces.map { (way: $0.way, coords: $0.coords) })
        // The gaps beside the lines that are drawn.
        let gaps = d.runs.isEmpty ? pieceGaps : runGaps

        let drawn = d.runs.isEmpty ? zip(d.pieces.map(\.way), pieces).map { $0 } : zip(d.runs.map(\.way), runs).map { $0 }
        // Labels keep off the line, then the arrows keep off the pins and the labels.
        let dots = [d.start, d.end].compactMap { $0 }.map(point) + d.legTags.map { point($0.coord) }
        let seen = view.map { a, b -> CGRect in
            let p = point(a), q = point(b)
            return CGRect(x: min(p.x, q.x), y: min(p.y, q.y), width: abs(p.x - q.x), height: abs(p.y - q.y))
        }
        // Measured in the system's face, a little wider than the map's own, with the outline on both sides.
        let font = UIFont.systemFont(ofSize: CGFloat(ThemeTokens.typeMapCaption), weight: .medium)
        let labels = d.legTags.map { (at: point($0.coord), width: ($0.text as NSString).size(withAttributes: [.font: font]).width.rounded(.up) + 2 * halo) }
        let tags = places(labels, dots: dots, lines: drawn.map(\.1), view: seen)
        var marks = dots
        for tag in tags {
            marks += stride(from: tag.frame.minX, through: tag.frame.maxX, by: 12).map { CGPoint(x: $0, y: tag.frame.midY) }
        }
        let arrows = Self.arrows(drawn.map { (way: $0.0, points: $0.1) }, avoid: marks, faded: gaps.flatMap { Array(zip($0, $0.dropFirst())) }).map { Arrow(at: back($0.at), way: $0.way, turn: Double($0.angle) * 180 / .pi) }
        return Laid(runs: runs.map { $0.map(back) }, pieces: pieces.map { $0.map(back) }, arrows: arrows,
                    gaps: gaps.map { $0.map(back) },
                    tags: zip(tags, labels).map { CGVector(dx: $0.frame.minX + halo - $1.at.x, dy: $0.frame.minY + halo - $1.at.y) },
                    tagBoxes: zip(tags, labels).map { $0.frame.offsetBy(dx: -$1.at.x, dy: -$1.at.y) })
    }
}
