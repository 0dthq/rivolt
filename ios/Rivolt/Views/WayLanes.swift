import SwiftUI

/// The share card's two lanes for a there and back (the web's map/ways.ts, smaller): each way drawn to the right of its travel, with arrows.
enum WayLanes {
    /// How far along each way its arrows sit: the two run opposite ways over one road, so these keep them apart.
    static let mapOut: [CGFloat] = [0.25, 0.55, 0.85], mapBack: [CGFloat] = [0.3, 0.6, 0.9]
    static let card: [CGFloat] = [0.2, 0.65]

    /// Points closer than this are dropped before the offset: jitter would fold the lane over itself.
    private static let spacing: CGFloat = 8

    /// `points` (y down) moved `offset` to the right of the direction of travel.
    static func lane(_ points: [CGPoint], offset: CGFloat) -> [CGPoint] {
        var p: [CGPoint] = []
        for q in points where p.last.map({ hypot(q.x - $0.x, q.y - $0.y) >= spacing }) ?? true { p.append(q) }
        if let end = points.last, p.count > 1 { p[p.count - 1] = end }
        guard p.count > 1 else { return points }
        func normal(_ i: Int) -> CGPoint {
            let dx = p[i + 1].x - p[i].x, dy = p[i + 1].y - p[i].y, d = max(hypot(dx, dy), 1e-6)
            return CGPoint(x: -dy / d, y: dx / d)
        }
        return p.indices.map { i in
            let a = normal(max(i - 1, 0)), b = normal(min(i, p.count - 2))
            let x = a.x + b.x, y = a.y + b.y, d = hypot(x, y)
            // The road turns straight back: keep the incoming side.
            let n = d < 1e-3 ? a : CGPoint(x: x / d, y: y / d)
            return CGPoint(x: p[i].x + n.x * offset, y: p[i].y + n.y * offset)
        }
    }

    static func path(_ points: [CGPoint]) -> Path {
        var line = Path()
        for (i, q) in points.enumerated() { if i == 0 { line.move(to: q) } else { line.addLine(to: q) } }
        return line
    }

    /// Where arrows go on one way's lines, `fractions` of the way along, and the heading there (radians, y down). The heading is
    /// taken over a longer stretch than the arrow sits on, so a zigzag under it does not turn it sideways.
    static func arrowPlaces(_ paths: [[CGPoint]], at fractions: [CGFloat]) -> [(at: CGPoint, angle: CGFloat)] {
        let steps = paths.flatMap { p in zip(p, p.dropFirst()).map { ($0, $1, hypot($1.x - $0.x, $1.y - $0.y)) } }.filter { $0.2 > 0 }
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
        return fractions.map { f in
            let here = point(total * f), from = point(total * (f - span)).at, to = point(total * (f + span)).at
            // A way that turns back on itself has no chord to read: keep the line's own heading.
            let angle = hypot(to.x - from.x, to.y - from.y) > total * span * 0.2 ? atan2(to.y - from.y, to.x - from.x) : here.angle
            return (here.at, angle)
        }
    }
    private static let span: CGFloat = 0.06

    /// An arrowhead on the card, pointing along `angle`: narrower than the gap to the other lane.
    static func head(at c: CGPoint, angle: CGFloat) -> Path {
        let ux = cos(angle), uy = sin(angle)
        func p(_ along: CGFloat, _ across: CGFloat) -> CGPoint { CGPoint(x: c.x + ux * along - uy * across, y: c.y + uy * along + ux * across) }
        var path = Path()
        path.move(to: p(18, 0))
        path.addLine(to: p(-16, 15))
        path.addLine(to: p(-7, 0))
        path.addLine(to: p(-16, -15))
        path.closeSubpath()
        return path
    }

    /// The lanes' arrows, over lines that are already drawn: `lines` are the segments' points, `tags` their ways.
    static func drawArrows(_ ctx: GraphicsContext, _ lines: [[CGPoint]], tags: [String], edge: Color) {
        for way in ["out", "back"] {
            let paths = zip(lines, tags).filter { $0.1 == way }.map { lane($0.0, offset: offset) }
            guard let color = TripReceiptCanvas.wayColor(way) else { continue }
            for arrow in arrowPlaces(paths, at: card) {
                let h = head(at: arrow.at, angle: arrow.angle)
                ctx.stroke(h, with: .color(edge), style: StrokeStyle(lineWidth: 5, lineJoin: .round))
                ctx.fill(h, with: .color(color))
            }
        }
    }
    /// Each lane's distance from the road, in the card's pixels (the web's card look).
    static let offset: CGFloat = 11
}
