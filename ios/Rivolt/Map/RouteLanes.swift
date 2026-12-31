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
        /// Where each of the drawing's labels ("Parked 13 min") is drawn: the text's top left corner, in points from the label's own point.
        var tags: [CGVector] = []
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
    static func flat(_ d: RouteSnap.Drawing) -> Laid { Laid(runs: d.runs.map(\.coords), pieces: d.pieces.map(\.coords), arrows: []) }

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
        func lanes(_ lines: [(way: String, points: [CGPoint])]) -> [[CGPoint]] {
            WayLanes.lanes(lines, look: WayLanes.map, taper: 28, join: 100 / metersPerPoint)
        }
        let runs = lanes(d.runs.map { (way: $0.way, points: $0.coords.map(point)) })
        let pieces = lanes(d.pieces.map { (way: $0.way, points: $0.coords.map(point)) })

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
        var marks: [(at: CGPoint, clear: CGFloat)] = dots.map { ($0, 28) }
        for tag in tags {
            marks += stride(from: tag.frame.minX, through: tag.frame.maxX, by: 12).map { (CGPoint(x: $0, y: tag.frame.midY), 28) }
        }
        var arrows: [Arrow] = []
        for way in ["out", "back"] {
            for place in WayLanes.arrowPlaces(drawn.filter { $0.0 == way }.map(\.1), avoid: marks) {
                arrows.append(Arrow(at: back(place.at), way: way, turn: Double(place.angle) * 180 / .pi))
            }
        }
        return Laid(runs: runs.map { $0.map(back) }, pieces: pieces.map { $0.map(back) }, arrows: arrows,
                    tags: zip(tags, labels).map { CGVector(dx: $0.frame.minX + halo - $1.at.x, dy: $0.frame.minY + halo - $1.at.y) })
    }
}
