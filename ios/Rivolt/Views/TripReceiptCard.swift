import SwiftUI

/// Told how tall the receipt came out, so the PNG is cut to exactly that (the web's `paintReceipt` measures the same way).
final class ReceiptProbe {
    var height: CGFloat?
}

/// The trip receipt (the web's receiptCard.ts): a till receipt on a dark ground, as tall as it needs to be. System fonts only, and the PNG
/// carries no metadata text.
struct TripReceiptCanvas: View {
    let model: TripReceiptModel
    /// The map under the route; nil draws the route as a plain line.
    var basemap: ShareBasemap.Picture?
    /// The canvas height. The first pass is tall and a probe learns the paper's height; the second is cut to it.
    var height: CGFloat = 8000
    var probe: ReceiptProbe?
    /// Light or dark paper.
    var theme = ReceiptTheme.light

    static let width: CGFloat = 1080
    private static let pad: CGFloat = 80
    private static let edge: CGFloat = 36
    /// The box of the route map, in the card's pixels.
    static let mapSize = CGSize(width: width - 2 * (edge + pad), height: 560)
    /// The paper's colours, the web's RECEIPT_COLORS through the generated tokens.
    struct Inks {
        let ground, paper, ink, muted, rule: Color
        init(_ theme: ReceiptTheme) {
            func pick(_ p: ThemeTokens.Pair) -> Color { Theme.fixed(theme == .light ? p.light : p.dark) }
            ground = pick(ThemeTokens.receiptGround)
            paper = pick(ThemeTokens.receiptPaper)
            ink = pick(ThemeTokens.receiptInk)
            muted = pick(ThemeTokens.receiptMuted)
            rule = pick(ThemeTokens.receiptRule)
        }
    }

    var body: some View {
        Canvas { ctx, _ in
            let inks = Inks(theme)
            let paperH = Self.draw(ctx, model, basemap, theme: theme, canvasHeight: height)
            probe?.height = paperH
            // The bottom edge: ground below the paper, with a scallop of ground bites into it.
            ctx.fill(Path(CGRect(x: 0, y: paperH, width: Self.width, height: Self.edge + 20)), with: .color(inks.ground))
            var x = Self.edge + 18
            while x < Self.width - Self.edge {
                ctx.fill(Path(ellipseIn: CGRect(x: x - 14, y: paperH - 14, width: 28, height: 28)), with: .color(inks.ground))
                x += 36
            }
        }
        .frame(width: Self.width, height: height)
        .environment(\.colorScheme, .light)
        .accessibilityHidden(true)
    }

    private enum Face { case mono, sans }

    private static func resolved(_ ctx: GraphicsContext, _ s: String, _ size: CGFloat, _ weight: Font.Weight, _ face: Face, _ color: Color) -> GraphicsContext.ResolvedText {
        ctx.resolve(Text(s).font(.system(size: size, weight: weight, design: face == .mono ? .monospaced : .default)).foregroundColor(color))
    }

    private static func measure(_ ctx: GraphicsContext, _ s: String, _ size: CGFloat, _ weight: Font.Weight, _ face: Face) -> CGFloat {
        resolved(ctx, s, size, weight, face, .black).measure(in: CGSize(width: CGFloat.infinity, height: CGFloat.infinity)).width
    }

    private enum Align { case leading, trailing, center }

    private static func text(_ ctx: GraphicsContext, _ s: String, _ size: CGFloat, _ weight: Font.Weight, _ face: Face, _ color: Color,
                             x: CGFloat, y: CGFloat, align: Align = .leading) {
        let r = resolved(ctx, s, size, weight, face, color)
        let m = r.measure(in: CGSize(width: CGFloat.infinity, height: CGFloat.infinity))
        let left = align == .leading ? x : align == .trailing ? x - m.width : x - m.width / 2
        ctx.draw(r, at: CGPoint(x: left, y: y - r.firstBaseline(in: m)), anchor: .topLeading)
    }

    private static func clip(_ ctx: GraphicsContext, _ s: String, _ size: CGFloat, _ weight: Font.Weight, _ face: Face, max: CGFloat) -> String {
        if measure(ctx, s, size, weight, face) <= max { return s }
        var t = s
        while t.count > 1 && measure(ctx, t + "…", size, weight, face) > max { t.removeLast() }
        return t + "…"
    }

    /// Breaks text at spaces into lines no wider than max, so a long place name moves to the next line instead of being cut off.
    private static func wrap(_ ctx: GraphicsContext, _ s: String, _ size: CGFloat, _ weight: Font.Weight, _ face: Face, max: CGFloat) -> [String] {
        var out: [String] = []
        var line = ""
        for word in s.split(separator: " ", omittingEmptySubsequences: true).map(String.init) {
            let next = line.isEmpty ? word : "\(line) \(word)"
            if !line.isEmpty && measure(ctx, next, size, weight, face) > max {
                out.append(line)
                line = word
            } else {
                line = next
            }
        }
        if !line.isEmpty { out.append(line) }
        return out.isEmpty ? [""] : out
    }

    private static func rule(_ ctx: GraphicsContext, _ color: Color, y: CGFloat, from: CGFloat, to: CGFloat, dotted: Bool = false) {
        var p = Path()
        p.move(to: CGPoint(x: from, y: y))
        p.addLine(to: CGPoint(x: to, y: y))
        ctx.stroke(p, with: .color(color), style: StrokeStyle(lineWidth: 3, dash: dotted ? [2, 8] : [14, 10]))
    }

    /// The web's grey for a drive on a there and back that is neither way.
    static let betweenInk = Color(red: 0x6B / 255.0, green: 0x72 / 255.0, blue: 0x80 / 255.0)

    /// A way's colour on the receipt's paper, the same on the map, the plain lines and the legend (the web's WAY_LIGHT).
    static func wayColor(_ tag: String, _ theme: ReceiptTheme = .light) -> Color? {
        func pick(_ p: ThemeTokens.Pair) -> Color { Theme.fixed(theme == .light ? p.light : p.dark) }
        switch tag {
        case "out": return pick(ThemeTokens.receiptWayOut)
        case "back": return pick(ThemeTokens.receiptWayBack)
        default: return nil
        }
    }

    /// The paths fitted into the box (equirectangular, so a mile north is as long as a mile east), each its own line so the cut-off stretches are
    /// never joined. Bare: no marker or label.
    private static func drawRoute(_ ctx: GraphicsContext, _ paths: [[DriveRoute.Point]], ways: [String], theme: ReceiptTheme, x: CGFloat, y: CGFloat, w: CGFloat, h: CGFloat) {
        let all = paths.flatMap { $0 }
        guard let minLat = all.map(\.lat).min(), let maxLat = all.map(\.lat).max(),
              let minLon = all.map(\.lon).min(), let maxLon = all.map(\.lon).max() else { return }
        let kx = cos((minLat + maxLat) / 2 * .pi / 180)
        let spanX = max((maxLon - minLon) * kx, 1e-6)
        let spanY = max(maxLat - minLat, 1e-6)
        let k = min(w / spanX, h / spanY)
        let ox = x + (w - spanX * k) / 2
        let oy = y + (h - spanY * k) / 2
        let onPage = paths.map { $0.map { CGPoint(x: ox + ($0.lon - minLon) * kx * k, y: oy + (maxLat - $0.lat) * k) } }
        let laid = ways.isEmpty ? onPage : WayLanes.cardLanes(onPage, tags: ways)
        for n in paths.indices.sorted(by: { a, b in (a < ways.count && !ways[a].isEmpty ? 1 : 0, a) < (b < ways.count && !ways[b].isEmpty ? 1 : 0, b) }) {
            let way = n < ways.count ? wayColor(ways[n], theme) : nil
            ctx.stroke(WayLanes.path(laid[n]), with: .color(way ?? (ways.isEmpty ? Inks(theme).ink : betweenInk)), style: StrokeStyle(lineWidth: ways.isEmpty ? 7 : WayLanes.card.line, lineCap: .round, lineJoin: .round))
        }
        if !ways.isEmpty { WayLanes.drawArrows(ctx, laid, tags: ways, theme: theme) }
    }

    /// Lays the receipt out from the top and returns where the paper ends.
    private static func draw(_ ctx: GraphicsContext, _ m: TripReceiptModel, _ basemap: ShareBasemap.Picture?, theme: ReceiptTheme, canvasHeight: CGFloat) -> CGFloat {
        let c = Inks(theme)
        let (ground, paper, ink, muted) = (c.ground, c.paper, c.ink, c.muted)
        let l = edge + pad
        let r = width - edge - pad
        let inner = r - l
        ctx.fill(Path(CGRect(x: 0, y: 0, width: width, height: canvasHeight)), with: .color(ground))
        ctx.fill(Path(CGRect(x: edge, y: edge, width: width - 2 * edge, height: canvasHeight)), with: .color(paper))
        var y = edge + 100
        text(ctx, m.head.0, 30, .bold, .mono, ink, x: l, y: y)
        text(ctx, m.head.1, 30, .bold, .mono, ink, x: r, y: y, align: .trailing)
        y += 90
        var size: CGFloat = 64
        while size > 34 && measure(ctx, m.title, size, .heavy, .sans) > inner { size -= 4 }
        // A name of the person's own can be longer than one line at the smallest size.
        let title = wrap(ctx, m.title, size, .heavy, .sans, max: inner)
        for (i, t) in title.enumerated() { text(ctx, clip(ctx, t, size, .heavy, .sans, max: inner), size, .heavy, .sans, ink, x: l, y: y + CGFloat(i) * (size + 8)) }
        y += CGFloat(title.count - 1) * (size + 8) + 50
        // With nothing to say under the title, no empty line is left there.
        if !m.sub.isEmpty {
            text(ctx, clip(ctx, m.sub, 28, .regular, .mono, max: inner), 28, .regular, .mono, muted, x: l, y: y)
            y += 40
        }
        // A segment too short to draw goes together with its way.
        let decoded = (m.map ?? []).map { DriveRoute.decode($0, precision: 6) }
        let paths = decoded.filter { $0.count >= 2 }
        let tags = m.ways.map { w in zip(decoded, w.tags).filter { $0.0.count >= 2 }.map(\.1) } ?? []
        if !paths.isEmpty {
            if let basemap {
                MoneyShareCardCanvas.drawBasemap(ctx, basemap, ways: tags, x: l, y: y, w: mapSize.width, h: mapSize.height)
            } else {
                drawRoute(ctx, paths, ways: tags, theme: theme, x: l, y: y + 10, w: mapSize.width, h: mapSize.height - 20)
            }
            y += mapSize.height + 40
            if let ways = m.ways {
                var x = l
                for (tag, name) in [("out", ways.out), ("back", ways.back)] {
                    ctx.fill(Path(CGRect(x: x, y: y - 14, width: 44, height: 9)), with: .color(wayColor(tag, theme) ?? ink))
                    text(ctx, name, 28, .regular, .mono, ink, x: x + 58, y: y)
                    x += 58 + measure(ctx, name, 28, .regular, .mono) + 46
                }
                y += 40
            }
        } else {
            y += 20
        }
        rule(ctx, c.rule, y: y, from: l, to: r)
        y += 60
        for line in m.lines {
            text(ctx, line.right, 32, .bold, .mono, ink, x: r, y: y, align: .trailing)
            let rw = measure(ctx, line.right, 32, .bold, .mono)
            text(ctx, clip(ctx, line.title, 32, .bold, .mono, max: inner - rw - 24), 32, .bold, .mono, ink, x: l, y: y)
            y += 40
            if !line.sub.isEmpty || !line.subRight.isEmpty {
                text(ctx, line.subRight, 27, .regular, .mono, muted, x: r, y: y, align: .trailing)
                let sw = measure(ctx, line.subRight, 27, .regular, .mono)
                let wrapped = wrap(ctx, line.sub, 27, .regular, .mono, max: inner - sw - 24)
                for (i, t) in wrapped.enumerated() {
                    text(ctx, clip(ctx, t, 27, .regular, .mono, max: inner - sw - 24), 27, .regular, .mono, muted, x: l, y: y + CGFloat(i) * 36)
                }
                y += 40 + CGFloat(wrapped.count - 1) * 36
            }
            y += 22
        }
        // A receipt with no rows (a drive) goes from the first rule straight to its totals.
        if !m.lines.isEmpty {
            rule(ctx, c.rule, y: y - 6, from: l, to: r)
            y += 50
        }
        for t in m.totals + (m.cost.map { [$0] } ?? []) {
            let lw = measure(ctx, t.label, 32, .regular, .mono)
            let vw = measure(ctx, t.value, 32, .bold, .mono)
            // The dotted leader sits between the label and the value.
            if l + lw + 12 < r - vw - 12 { rule(ctx, c.rule, y: y - 8, from: l + lw + 12, to: r - vw - 12, dotted: true) }
            text(ctx, t.label, 32, .regular, .mono, ink, x: l, y: y)
            text(ctx, t.value, 32, .bold, .mono, ink, x: r, y: y, align: .trailing)
            if let note = t.note {
                y += 38
                text(ctx, note, 27, .regular, .mono, muted, x: r, y: y, align: .trailing)
            }
            y += 52
        }
        y += 4
        rule(ctx, c.rule, y: y, from: l, to: r)
        y += 90
        text(ctx, m.big.0, 68, .heavy, .sans, ink, x: l, y: y)
        text(ctx, m.big.1, 68, .heavy, .sans, ink, x: r, y: y, align: .trailing)
        if let note = m.bigNote {
            y += 44
            text(ctx, note, 27, .regular, .mono, muted, x: r, y: y, align: .trailing)
        }
        y += 24
        rule(ctx, c.rule, y: y + 10, from: l, to: r)
        y += 80
        for line in m.footer {
            text(ctx, line, 26, .regular, .mono, muted, x: width / 2, y: y, align: .center)
            y += 38
        }
        return y + 20
    }

    /// The receipt as a PNG, made on the phone: one tall pass to find where the paper ends, then one cut to it.
    @MainActor
    static func png(_ model: TripReceiptModel, basemap: ShareBasemap.Picture? = nil, theme: ReceiptTheme = .light) -> Data? {
        let probe = ReceiptProbe()
        let first = ImageRenderer(content: TripReceiptCanvas(model: model, basemap: basemap, probe: probe, theme: theme))
        first.scale = 1
        _ = first.uiImage
        guard let paperH = probe.height else { return nil }
        let r = ImageRenderer(content: TripReceiptCanvas(model: model, basemap: basemap, height: paperH + edge, theme: theme))
        r.scale = 1
        return r.uiImage?.pngData()
    }
}
