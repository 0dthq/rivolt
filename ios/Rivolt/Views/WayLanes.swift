import SwiftUI

/// The share card's two lanes for a there and back (the web's map/ways.ts, smaller): each way drawn to the right of its travel, with arrows.
enum WayLanes {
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

    /// Arrow heads a third and two thirds along, pointing the way of travel; none on a line too short to carry one.
    static func arrows(_ points: [CGPoint]) -> Path {
        var heads = Path()
        let steps = zip(points, points.dropFirst()).map { hypot($1.x - $0.x, $1.y - $0.y) }
        let total = steps.reduce(0, +)
        guard total > 80 else { return heads }
        for at in [total / 3, total * 2 / 3] {
            var left = at
            for (i, len) in steps.enumerated() {
                if left > len || len <= 0 { left -= len; continue }
                let a = points[i], b = points[i + 1]
                let ux = (b.x - a.x) / len, uy = (b.y - a.y) / len
                let c = CGPoint(x: a.x + ux * left, y: a.y + uy * left)
                heads.move(to: CGPoint(x: c.x + ux * 12, y: c.y + uy * 12))
                heads.addLine(to: CGPoint(x: c.x - ux * 9 - uy * 10, y: c.y - uy * 9 + ux * 10))
                heads.addLine(to: CGPoint(x: c.x - ux * 9 + uy * 10, y: c.y - uy * 9 - ux * 10))
                heads.closeSubpath()
                break
            }
        }
        return heads
    }
}
