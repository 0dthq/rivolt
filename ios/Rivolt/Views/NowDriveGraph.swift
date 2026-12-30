import SwiftUI

/// The Now card's driving graph (design_preview key now_drive_graph): this drive's speed as one soft line with a glow, and the battery as a
/// quieter second line in a band of its own, named at both ends ("71%" where the drive began, "67%" now). The labels are placed so that none
/// touches a line or another label (`layout`). Read-only; the numbers come from NowDriveGraphModel.
struct NowDriveGraph: View {
    let model: NowDriveGraphModel
    /// "12 mi to Work · arrive 12:05 PM", or nil with no trip: spoken with the graph. The card's answer shows it, so it is not drawn here.
    var destination: String?
    /// The drive mode, and the gear when it is not Drive ("Reverse · All-Purpose"), quiet, at the end of the legend's row.
    var note: String?
    /// The battery now, whole percent: with the model's start reading, the two ends of the battery line are named.
    var nowPct: Int?
    /// The way line above the graph already says "Left 9:19 AM", so the axis says the time alone.
    var startNamed = false

    /// The plot's height, also the "just started" frame's, so the card does not change height when the line appears.
    static let plotHeight: CGFloat = 156
    static let padT: CGFloat = 18
    static let padB: CGFloat = 26
    static let padL: CGFloat = 6
    static let padR: CGFloat = 10
    private var padL: CGFloat { Self.padL }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            header
            plot.frame(height: Self.plotHeight)
            legend
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(model.spoken + (destination.map { ". \($0)" } ?? ""))
        .accessibilityIdentifier("now-drive-graph")
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("This drive").themeText(.label)
            Spacer(minLength: 0)
            if let change = model.change {
                (Text(change).font(Theme.sans(ThemeTokens.typeSubline, .semibold, relativeTo: .footnote)).foregroundColor(Theme.textPrimary)
                    + Text(" battery").font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).foregroundColor(Theme.textSecondary))
                    .monospacedDigit()
                    .accessibilityIdentifier("now-drive-change")
            } else {
                Text(model.since).themeText(.caption, color: Theme.textSecondary).monospacedDigit().accessibilityIdentifier("now-drive-since")
            }
        }
    }

    /// Where the plot's points and labels go, worked out apart from the drawing so a test can check that no label touches a line or another label.
    struct Layout {
        var speed: [CGPoint]
        var soc: [CGPoint]
        var now: CGPoint
        /// The top speed's label and its centre.
        var top: (text: String, at: CGPoint)?
        /// The battery's value where the drive began and its value now, each by its end of the battery line.
        var start: (text: String, at: CGPoint)?
        var end: (text: String, at: CGPoint)?

        var boxes: [CGRect] {
            [top, start, end].compactMap { $0 }.map { NowGraphLabelPlacement.box($0.at, NowGraphLabelPlacement.size(of: $0.text)) }
        }
    }

    static func layout(_ m: NowDriveGraphModel, nowPct: Int?, w: CGFloat, h: CGFloat) -> Layout {
        let base = h - padB
        let at = { (p: NowDriveGraphModel.Pt) in CGPoint(x: padL + p.x * (w - padL - padR), y: padT + (1 - p.y) * (base - padT)) }
        let speed = m.speed.map(at)
        // The battery is drawn in a band of its own height, clear of the floor: a few percent used is not a line falling to empty.
        let soc = m.soc.map { at(.init(x: $0.x, y: 0.34 + 0.44 * $0.y)) }
        let now = at(m.last)
        let bounds = CGRect(x: 0, y: 0, width: w, height: base - 2)
        var fences: [[CGPoint]] = [NowGraphLabelPlacement.fence(now, CGSize(width: 16, height: 16))]
        var out = Layout(speed: speed, soc: soc, now: now)
        // The battery line's two ends first (each stays by its end), then the top speed keeps off both.
        if let a = soc.first, let b = soc.last, let s = m.startPct, let n = nowPct {
            let sText = "\(s)%", nText = "\(n)%"
            let sSize = NowGraphLabelPlacement.size(of: sText), nSize = NowGraphLabelPlacement.size(of: nText)
            let sAt = NowGraphLabelPlacement.place(preferred: CGPoint(x: a.x + sSize.width / 2 + 2, y: a.y + 14), size: sSize, lines: [speed, soc] + fences, bounds: bounds, maxDx: 30, maxDy: 36)
            fences.append(NowGraphLabelPlacement.fence(sAt, sSize))
            let nAt = NowGraphLabelPlacement.place(preferred: CGPoint(x: b.x - nSize.width / 2 - 2, y: b.y + 14), size: nSize, lines: [speed, soc] + fences, bounds: bounds, maxDx: 30, maxDy: 36)
            fences.append(NowGraphLabelPlacement.fence(nAt, nSize))
            out.start = (sText, sAt)
            out.end = (nText, nAt)
        }
        if let top = m.top {
            out.top = (top.label, topLabelCenter(top: at(top.pt), label: top.label, speed: speed, soc: soc, now: now, w: w, base: base, avoid: fences))
        }
        return out
    }

    private var plot: some View {
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let base = h - Self.padB
            let padT = Self.padT
            let l = Self.layout(model, nowPct: nowPct, w: w, h: h)
            let speed = l.speed
            let soc = l.soc
            let now = l.now
            ZStack(alignment: .topLeading) {
                Canvas { ctx, _ in
                    let line = Self.path(speed)
                    var fill = line
                    fill.addLine(to: CGPoint(x: now.x, y: base))
                    fill.addLine(to: CGPoint(x: speed.first?.x ?? 0, y: base))
                    fill.closeSubpath()
                    ctx.fill(fill, with: .linearGradient(Gradient(colors: [Theme.accent.opacity(0.18), Theme.accent.opacity(0)]),
                                                        startPoint: CGPoint(x: 0, y: padT), endPoint: CGPoint(x: 0, y: base)))
                    if soc.count > 1 {
                        ctx.stroke(Self.path(soc), with: .color(Theme.estimate.opacity(0.6)), style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                    }
                    var glow = ctx
                    glow.addFilter(.blur(radius: 4))
                    glow.stroke(line, with: .color(Theme.accent.opacity(0.5)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
                    ctx.stroke(line, with: .color(Theme.accent.opacity(0.95)), style: StrokeStyle(lineWidth: 2.6, lineCap: .round, lineJoin: .round))
                    Self.dot(&ctx, now)
                }
                if let top = l.top {
                    text(top.text, x: top.at.x, y: top.at.y, anchor: .center, w: w, h: h, color: Theme.textTertiary, halo: true)
                        .accessibilityIdentifier("now-drive-top")
                }
                if let s = l.start { text(s.text, x: s.at.x, y: s.at.y, anchor: .center, w: w, h: h, color: Theme.textSecondary, halo: true) }
                if let e = l.end { text(e.text, x: e.at.x, y: e.at.y, anchor: .center, w: w, h: h, color: Theme.textSecondary, halo: true) }
                text(startNamed || w < 260 ? model.startTime : "Left \(model.startTime)", x: padL, y: h - 8, anchor: .leading, w: w, h: h, color: Theme.textTertiary)
                if now.x - padL > 170 { text(model.edge, x: model.edge == "now" ? now.x : w, y: h - 8, anchor: model.edge == "now" ? .center : .trailing, w: w, h: h, color: Theme.textTertiary) }
            }
        }
    }

    /// Where the top-speed label goes: above its reading, but never on the speed or battery line, nor on another label (`avoid`: each as a
    /// fence of lines); the nearest free spot when that one is taken.
    static func topLabelCenter(top: CGPoint, label: String, speed: [CGPoint], soc: [CGPoint], now: CGPoint, w: CGFloat, base: CGFloat, padL: CGFloat = 6, avoid: [[CGPoint]] = []) -> CGPoint {
        let size = NowGraphLabelPlacement.size(of: label)
        let preferred = CGPoint(x: min(max(top.x, padL + 24), now.x - 40), y: max(top.y - 12, 10))
        return NowGraphLabelPlacement.place(preferred: preferred, size: size, lines: [speed, soc] + avoid, bounds: CGRect(x: 0, y: 0, width: w, height: base - 2))
    }

    private var legend: some View {
        HStack(alignment: .center, spacing: 12) {
            FlowLayout(spacing: 16) {
                item(Theme.accent, "Speed (\(model.speedUnit))")
                if !model.soc.isEmpty { item(Theme.estimate, "Battery") }
            }
            if let note {
                Spacer(minLength: 0)
                Text(note).themeText(.caption, color: Theme.textSecondary).lineLimit(1)
            }
        }
        .padding(.top, 4)
    }

    private func item(_ color: Color, _ label: String) -> some View {
        HStack(spacing: 6) {
            Capsule().fill(color).frame(width: 14, height: 2)
            Text(label).themeText(.caption, color: Theme.textSecondary)
        }
    }

    /// A short label with its leading, centre or trailing edge at `x`.
    private func text(_ s: String, x: CGFloat, y: CGFloat, anchor: HorizontalAlignment, w: CGFloat, h: CGFloat, color: Color, halo: Bool = false) -> some View {
        let label = Text(s).font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).monospacedDigit().foregroundStyle(color).fixedSize()
            // The top label sits over the battery line at times: a ring of the card's own colour keeps it readable (web draws it with a stroke behind the text).
            .shadow(color: halo ? Theme.card : .clear, radius: 1.5).shadow(color: halo ? Theme.card : .clear, radius: 1.5)
        let align: Alignment = anchor == .leading ? .leading : anchor == .trailing ? .trailing : .center
        let box: CGFloat = anchor == .leading ? max(w - x, 1) : anchor == .trailing ? max(x, 1) : w
        let cx: CGFloat = anchor == .leading ? x + box / 2 : anchor == .trailing ? x / 2 : x
        return label.frame(width: box, alignment: align).position(x: cx, y: y)
            .frame(width: w, height: h, alignment: .topLeading)
    }

    private static func path(_ pts: [CGPoint]) -> Path {
        var p = Path()
        guard let first = pts.first else { return p }
        p.move(to: first)
        if pts.count == 1 { return p }
        for s in NowGraphCurve.segments(pts) { p.addCurve(to: s.end, control1: s.c1, control2: s.c2) }
        return p
    }

    private static func dot(_ ctx: inout GraphicsContext, _ p: CGPoint) {
        var layer = ctx
        layer.addFilter(.blur(radius: 3))
        layer.fill(Path(ellipseIn: CGRect(x: p.x - 10, y: p.y - 10, width: 20, height: 20)), with: .color(Theme.accent.opacity(0.35)))
        ctx.fill(Path(ellipseIn: CGRect(x: p.x - 4.5, y: p.y - 4.5, width: 9, height: 9)), with: .color(Theme.accent))
    }
}

/// The first minute or two of a drive, before there is a line to draw: the frame is already there, with its header and legend, so the card keeps its height.
struct NowDriveStart: View {
    /// "since 11:38 AM"; nil while the drive's start has not been read, when the frame only holds the graph's place.
    let since: String?
    let speedUnit: String
    /// "Drive just started" in the first minutes of a drive; later "No speed readings yet" (the stream is down, a long gap).
    var justStarted = true
    /// Spoken with the frame; the card's answer shows it.
    var destination: String?
    /// The drive mode, and the gear whenever it is not Drive, as under the graph.
    var note: String?

    private var words: String { since == nil ? " " : justStarted ? "Drive just started" : "No speed readings yet" }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text("This drive").themeText(.label)
                Spacer(minLength: 0)
                if let since { Text(since).themeText(.caption, color: Theme.textSecondary).monospacedDigit().accessibilityIdentifier("now-drive-since") }
            }
            Text(words).themeText(.subline, color: Theme.textSecondary)
                .frame(maxWidth: .infinity, minHeight: NowDriveGraph.plotHeight)
                .accessibilityIdentifier("now-drive-just-started")
            HStack(spacing: 6) {
                Capsule().fill(Theme.accent).frame(width: 14, height: 2)
                Text("Speed (\(speedUnit))").themeText(.caption, color: Theme.textSecondary)
                if let note {
                    Spacer(minLength: 0)
                    Text(note).themeText(.caption, color: Theme.textSecondary).lineLimit(1).accessibilityIdentifier("now-drive-note")
                }
            }
            .padding(.top, 4)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel((since.map { "\(words), \($0)" } ?? "This drive, reading") + (destination.map { ". \($0)" } ?? ""))
        .accessibilityIdentifier("now-drive-graph")
    }
}

/// The way to the destination: one slim line under the arrival, from the drive's start to the place, with the truck's position by the
/// clock. Time only, so nothing here reads as a forecast of the battery.
struct NowWayLine: View {
    /// The share of the way driven, 0...1.
    let progress: CGFloat
    /// "9:19 AM".
    let start: String
    /// "25 min to go".
    let toGo: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Canvas { ctx, size in
                let y = size.height / 2
                let x = max(5 + progress * (size.width - 10), 16)  // a short driven part from the first minute
                var done = Path()
                done.move(to: CGPoint(x: 1, y: y)); done.addLine(to: CGPoint(x: x, y: y))
                ctx.stroke(done, with: .color(Theme.accent.opacity(0.9)), style: StrokeStyle(lineWidth: 2, lineCap: .round))
                if size.width - x > 20 {
                    var ahead = Path()
                    ahead.move(to: CGPoint(x: x + 9, y: y)); ahead.addLine(to: CGPoint(x: size.width - 11, y: y))
                    ctx.stroke(ahead, with: .color(Theme.textTertiary), style: StrokeStyle(lineWidth: 2, lineCap: .round, dash: [0.1, 6]))
                }
                ctx.stroke(Path(ellipseIn: CGRect(x: size.width - 9, y: y - 4, width: 8, height: 8)), with: .color(Theme.textSecondary), lineWidth: 1.5)
                var halo = ctx
                halo.addFilter(.blur(radius: 3))
                halo.fill(Path(ellipseIn: CGRect(x: x - 8, y: y - 8, width: 16, height: 16)), with: .color(Theme.accent.opacity(0.35)))
                ctx.fill(Path(ellipseIn: CGRect(x: x - 4.5, y: y - 4.5, width: 9, height: 9)), with: .color(Theme.accent))
            }
            .frame(height: 18)
            HStack(alignment: .firstTextBaseline, spacing: 12) {
                Text("Left \(start)").themeText(.caption, color: Theme.textTertiary).monospacedDigit().lineLimit(1)
                Spacer(minLength: 0)
                if let toGo { Text(toGo).themeText(.caption, color: Theme.textSecondary).monospacedDigit().lineLimit(1) }
            }
        }
        .accessibilityHidden(true)
    }
}
