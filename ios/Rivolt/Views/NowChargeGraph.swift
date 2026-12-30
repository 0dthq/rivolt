import SwiftUI

/// The Now card's charging graph (design_preview key now_charge_graph): the open charge's battery alone in the plot, one soft line with a glow,
/// and the way on to the limit as a soft dotted continuation ending in a small pill that names the level. Under it the battery's temperature as
/// a small figure with a slim line of its own (`NowChargeMeasure`; the card draws the charger's power the same way, large, above the graph).
/// Too little to draw: one line says so in the plot's place, so nothing on the card moves when the graph arrives. Read-only; the figures come from NowChargeGraphModel.
struct NowChargeGraph: View {
    /// Nil while the charge has too little to draw.
    let model: NowChargeGraphModel?

    @Environment(\.colorScheme) private var scheme
    /// How much larger the graph's text is than at the default size: the label boxes below are laid out in points, so they grow with it.
    @ScaledMetric(relativeTo: .caption) private var textScale: CGFloat = 1

    static let padT: CGFloat = 28
    static let padB: CGFloat = 22
    static let padL: CGFloat = 6
    static let padR: CGFloat = 10
    /// Flat enough that the whole card, the cost included, fits on the screen.
    static let plotHeight: CGFloat = 104
    private var padT: CGFloat { Self.padT }
    private var padL: CGFloat { Self.padL }
    private var padR: CGFloat { Self.padR }

    /// The battery temperature's own colour, as the web's `ink.pack`.
    static func packInk(_ scheme: ColorScheme) -> Color { scheme == .light ? Color(red: 0.486, green: 0.227, blue: 0.929) : Color(red: 0.769, green: 0.71, blue: 0.992) }

    private var band: Color { scheme == .light ? Color(red: 0.388, green: 0.4, blue: 0.945) : Color(red: 0.506, green: 0.549, blue: 0.973) }

    var body: some View {
        // The same three rows with and without a graph: the header, the plot's place and the battery temperature's row.
        VStack(alignment: .leading, spacing: 4) {
            header(model)
            if let model {
                plot(model).frame(height: Self.plotHeight)
            } else {
                Text("Collecting this charge's first minutes. The graph appears shortly.")
                    .themeText(.subline, color: Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, minHeight: Self.plotHeight, alignment: .leading)
            }
            packRow
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(model?.spoken ?? "Collecting this charge's first minutes.")
        .accessibilityIdentifier(model == nil ? "now-charge-graph-collecting" : "now-charge-graph")
    }

    /// The battery's temperature; a dash holds the place while the truck has sent none.
    private var packRow: some View {
        let shown = model.flatMap { $0.showsPack ? $0 : nil }
        return NowChargeMeasure(value: shown?.packNow, unit: nil, note: shown == nil ? "Battery temperature" : "Battery" + (shown?.packStart.map { " · from \($0)" } ?? ""),
                                pts: shown?.pack ?? [], color: Self.packInk(scheme), big: false)
            .padding(.top, 2)
            .accessibilityIdentifier("now-charge-graph-pack")
    }

    private func header(_ m: NowChargeGraphModel?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("Battery while charging").themeText(.label)
            Spacer(minLength: 0)
            // With no change to show yet a blank in the same type keeps the row's height.
            let change = m?.change
            (Text(change ?? " ").font(Theme.sans(ThemeTokens.typeSubline, .semibold, relativeTo: .footnote)).foregroundColor(Theme.textPrimary)
                + Text(change == nil ? " " : " \(m?.since ?? "")").font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).foregroundColor(Theme.textSecondary))
                .monospacedDigit()
                .accessibilityIdentifier("now-charge-graph-change")
        }
    }

    /// Where the plot's points and labels go, worked out apart from the drawing so a test can check that no two labels touch.
    struct Layout {
        var soc: [CGPoint]
        var now: CGPoint
        var end: CGPoint?
        /// The start value ("15%"): its centre; nil when the charge is too young to have room for it.
        var start: CGPoint?
        var startText: String
        /// The value now ("44%"): the x of its leading or trailing edge and its centre's y.
        var nowText: String
        var nowX: CGFloat
        var nowY: CGFloat
        var nowLeading: Bool
        var nowWidth: CGFloat
        /// The limit's pill ("80%"), right-aligned at the plot's padding: its top, and its width for the checks.
        var pill: String?
        var pillTop: CGFloat
        var pillWidth: CGFloat
        /// "now" under the dot, when it is clear of the plug-in time.
        var axisNow: Bool

        /// The boxes of the labels inside the plot (start value, value now, pill), for the checks.
        func boxes(w: CGFloat, textScale: CGFloat = 1) -> [CGRect] {
            var out: [CGRect] = []
            if let start { out.append(NowGraphLabelPlacement.box(start, NowGraphLabelPlacement.size(of: startText))) }
            out.append(CGRect(x: nowLeading ? nowX : nowX - nowWidth, y: nowY - 8 * textScale, width: nowWidth, height: 16 * textScale))
            if pill != nil { out.append(CGRect(x: w - NowChargeGraph.padR - pillWidth, y: pillTop, width: pillWidth, height: 22 * textScale)) }
            return out
        }
    }

    static func layout(_ m: NowChargeGraphModel, w: CGFloat, h: CGFloat, textScale: CGFloat = 1) -> Layout {
        let base = h - padB
        let at = { (p: NowChargeGraphModel.Pt) in CGPoint(x: padL + p.x * (w - padL - padR), y: padT + (1 - p.y) * (base - padT)) }
        let soc = m.soc.map(at)
        let now = at(m.last)
        let end = m.estimate.map { at($0.end) }
        // The card's answer already says the time: the pill names the level only.
        let pill = m.estimate.map { String($0.pill.prefix { $0 != " " }) }
        let pillWidth = CGFloat(pill?.count ?? 0) * 6.5 * textScale + 24
        let pillLeft = w - padR - pillWidth
        let pillTop = max((end?.y ?? 0) - 30, 2)
        let nowText = "\(m.nowShown)%"
        let nowW = CGFloat(nowText.count) * 8.4 * textScale
        let valueLeft = now.x - padL > 60
        // Near the end of a charge the value now would sit under the limit's pill: it goes below the dot then, inside the card's right edge.
        let aboveY = max(now.y - 12, 12)
        let aboveX0 = valueLeft ? now.x - 10 - nowW : now.x + 10
        let nowBelow = end != nil && aboveY + 8 * textScale > pillTop - 4 && aboveY - 8 * textScale < pillTop + 22 * textScale + 4 && aboveX0 + nowW > pillLeft - 6
        let nowLeading = !valueLeft || nowBelow
        let nowX = nowBelow ? min(now.x + 8, w - padR - nowW) : (valueLeft ? now.x - 10 : now.x + 10)
        let nowY = nowBelow ? now.y + 24 : aboveY
        // The start value stays by the start point, off the battery line; a young charge has no room for it beside the value now.
        var start: CGPoint?
        let startText = "\(m.startShown)%"
        if now.x - padL > 90, let first = soc.first {
            let size = NowGraphLabelPlacement.size(of: startText)
            start = NowGraphLabelPlacement.place(preferred: CGPoint(x: first.x + 2 + size.width / 2, y: max(first.y - 14, 12)), size: size, lines: [soc],
                                                 bounds: CGRect(x: 0, y: 0, width: w, height: base - 2), maxDx: 20, maxDy: 30)
        }
        return Layout(soc: soc, now: now, end: end, start: start, startText: startText, nowText: nowText, nowX: nowX, nowY: nowY, nowLeading: nowLeading, nowWidth: nowW,
                      pill: pill, pillTop: pillTop, pillWidth: pillWidth, axisNow: now.x - padL > 170)
    }

    private func plot(_ m: NowChargeGraphModel) -> some View {
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let base = h - Self.padB
            let l = Self.layout(m, w: w, h: h, textScale: textScale)
            let soc = l.soc
            let now = l.now
            let end = l.end
            let startText = m.startedAt.formatted(date: .omitted, time: .shortened)
            ZStack(alignment: .topLeading) {
                Canvas { ctx, _ in
                    if let end {
                        var layer = ctx
                        layer.addFilter(.blur(radius: 9))
                        let r = CGRect(x: now.x + 12, y: padT + 4, width: max(end.x - now.x - 20, 4), height: base - padT - 4)
                        layer.fill(Path(roundedRect: r, cornerRadius: 28), with: .linearGradient(Gradient(colors: [band.opacity(0.08), band.opacity(0)]),
                                                                                                    startPoint: CGPoint(x: 0, y: r.minY), endPoint: CGPoint(x: 0, y: r.maxY)))
                    }
                    let line = Self.path(soc)
                    var fill = line
                    fill.addLine(to: CGPoint(x: now.x, y: base))
                    fill.addLine(to: CGPoint(x: soc.first?.x ?? 0, y: base))
                    fill.closeSubpath()
                    ctx.fill(fill, with: .linearGradient(Gradient(colors: [Theme.accent.opacity(0.18), Theme.accent.opacity(0)]),
                                                        startPoint: CGPoint(x: 0, y: padT), endPoint: CGPoint(x: 0, y: base)))
                    var glow = ctx
                    glow.addFilter(.blur(radius: 4))
                    glow.stroke(line, with: .color(Theme.accent.opacity(0.5)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
                    ctx.stroke(line, with: .color(Theme.accent.opacity(0.95)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
                    if let end {
                        // Leaves "now" as a curve: the slope of the battery line over its last stretch (never steeper than the way to the target), easing in
                        // level at the target. Same rule as the web.
                        let dx = end.x - now.x
                        let dy = end.y - now.y
                        let from = soc.first { $0.x >= now.x - max(24, 0.08 * (now.x - (soc.first?.x ?? now.x))) } ?? now
                        let m = now.x - from.x > 1 ? (now.y - from.y) / (now.x - from.x) : 0
                        let rise = min(0, max(dy, m * dx * 0.4))
                        var dots = Path()
                        dots.move(to: now)
                        dots.addCurve(to: end, control1: CGPoint(x: now.x + dx * 0.4, y: now.y + rise), control2: CGPoint(x: end.x - dx * 0.35, y: end.y))
                        ctx.stroke(dots, with: .color(Theme.accent.opacity(0.8)), style: StrokeStyle(lineWidth: 2.2, lineCap: .round, dash: [0.1, 7]))
                        Self.dot(&ctx, end, big: false)
                    }
                    if let s = soc.first { Self.dot(&ctx, s, big: false) }
                    Self.dot(&ctx, now, big: true)
                }
                if end != nil, let pill = l.pill {
                    pillView(pill).padding(.trailing, padR).padding(.top, l.pillTop).frame(width: w, height: h, alignment: .topTrailing)
                        .accessibilityIdentifier("now-charge-graph-estimate")
                }
                if let s = l.start {
                    text(l.startText, x: s.x, y: s.y, anchor: .center, w: w, h: h, color: Theme.textSecondary, strong: false)
                }
                text(l.nowText, x: l.nowX, y: l.nowY, anchor: l.nowLeading ? .leading : .trailing, w: w, h: h, color: Theme.textPrimary, strong: true)
                text(w >= 260 ? "Plugged in \(startText)" : startText, x: padL, y: h - 8, anchor: .leading, w: w, h: h, color: Theme.textTertiary, strong: false)
                if l.axisNow { text(m.edge, x: m.edge == "now" ? now.x : w, y: h - 8, anchor: m.edge == "now" ? .center : .trailing, w: w, h: h, color: Theme.textTertiary, strong: false) }
            }
        }
    }

    /// The pill ends at the plot's right padding, just above the target's dot.
    private func pillView(_ text: String) -> some View {
        Text(text).themeText(.caption, color: Theme.textBody)
            .padding(.horizontal, 10).padding(.vertical, 3)
            .background(Capsule().fill(Theme.textSecondary.opacity(0.15)))
            .fixedSize()
    }

    /// A short label with its leading, centre or trailing edge at `x`.
    private func text(_ s: String, x: CGFloat, y: CGFloat, anchor: HorizontalAlignment, w: CGFloat, h: CGFloat, color: Color, strong: Bool) -> some View {
        let label = Text(s)
            .font(strong ? Theme.sans(ThemeTokens.typeSubline, .semibold, relativeTo: .footnote) : Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption))
            .monospacedDigit().foregroundStyle(color).fixedSize()
        let align: Alignment = anchor == .leading ? .leading : anchor == .trailing ? .trailing : .center
        let box: CGFloat = anchor == .leading ? max(w - x, 1) : anchor == .trailing ? max(x, 1) : w
        let cx: CGFloat = anchor == .leading ? x + box / 2 : anchor == .trailing ? x / 2 : x
        return label.frame(width: box, alignment: align).position(x: cx, y: y)
            .frame(width: w, height: h, alignment: .topLeading)
    }

    static func path(_ pts: [CGPoint]) -> Path {
        var p = Path()
        guard let first = pts.first else { return p }
        p.move(to: first)
        if pts.count == 1 { return p }
        for s in NowGraphCurve.segments(pts) { p.addCurve(to: s.end, control1: s.c1, control2: s.c2) }
        return p
    }

    /// A small dot with a soft halo; the big one is the live "now" dot.
    private static func dot(_ ctx: inout GraphicsContext, _ p: CGPoint, big: Bool) {
        let halo: CGFloat = big ? 10 : 7
        var layer = ctx
        layer.addFilter(.blur(radius: 3))
        layer.fill(Path(ellipseIn: CGRect(x: p.x - halo, y: p.y - halo, width: halo * 2, height: halo * 2)), with: .color(Theme.accent.opacity(big ? 0.35 : 0.3)))
        let r: CGFloat = big ? 4.5 : 3
        ctx.fill(Path(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2)), with: .color(Theme.accent))
    }
}

/// One measure of the charge beside its own slim line: the value now (large for the charger's power, the card's second main figure; small for
/// the battery's temperature), under it its name and the value it started from, and to the right the line on its own scale. The figure's
/// column has a fixed width and the row a fixed height, so nothing moves when the value or the line arrives.
struct NowChargeMeasure: View {
    /// "101", "95°F"; nil until there is a reading: a dash holds the place.
    let value: String?
    /// "kW", set smaller beside the value.
    let unit: String?
    /// "Power · from 226 kW".
    let note: String
    let pts: [NowChargeGraphModel.Pt]
    let color: Color
    let big: Bool
    /// The note alone, with no figure and no dash (an offline truck): the row keeps its size.
    var noteOnly = false

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            VStack(alignment: .leading, spacing: big ? 0 : 1) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(value ?? "–")
                        .font(big ? Theme.sans(ThemeTokens.typeTitle * 1.5, .semibold, relativeTo: .largeTitle) : Theme.sans(ThemeTokens.typeSubline, .semibold, relativeTo: .footnote))
                        .foregroundStyle(Theme.textPrimary).monospacedDigit()
                    if let unit { Text(unit).themeText(.value, color: Theme.textSecondary) }
                }
                .lineLimit(1).minimumScaleFactor(0.7)
                .opacity(noteOnly ? 0 : 1)
                noteText.opacity(noteOnly ? 0 : 1)
            }
            .overlay(alignment: .leading) { if noteOnly { noteText } }
            .frame(width: typeSize.isAccessibilitySize ? nil : 132, alignment: .leading)
            Canvas { ctx, size in
                let line = Self.line(pts, in: size)
                guard let e = line.last else { return }
                ctx.stroke(NowChargeGraph.path(line), with: .color(color.opacity(0.9)), style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                ctx.fill(Path(ellipseIn: CGRect(x: e.x - 3, y: e.y - 3, width: 6, height: 6)), with: .color(color))
            }
            .frame(maxWidth: .infinity).frame(height: big ? 40 : 26)
        }
    }

    private var noteText: some View {
        Text(note).themeText(.caption, color: Theme.textSecondary).monospacedDigit().lineLimit(1).minimumScaleFactor(0.9)
    }

    /// The row's line across its whole width: from the first reading at the left edge to the latest at the right, whatever share of the charge
    /// has passed (the battery graph keeps the time axis to the finish; this row only shows how the value has moved so far).
    static func line(_ pts: [NowChargeGraphModel.Pt], in size: CGSize) -> [CGPoint] {
        let x0 = pts.map(\.x).min() ?? 0, x1 = pts.map(\.x).max() ?? 1
        let lo = pts.map(\.y).min() ?? 0, hi = pts.map(\.y).max() ?? 1
        let xSpan = max(x1 - x0, 0.0001), span = max(hi - lo, 0.08)
        return pts.map { CGPoint(x: 2 + ($0.x - x0) / xSpan * (size.width - 8), y: 5 + (1 - ($0.y - lo) / span) * (size.height - 10)) }
    }
}
