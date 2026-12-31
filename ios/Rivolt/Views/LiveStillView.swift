import SwiftUI

/// The Live page's parked and charging layouts (design_preview key ios_live_v2), in the web's order: the yellow box only when something is
/// wrong, then parked: the truck, "Battery and cabin", "Truck"; charging: the session, "Battery and cabin", a small truck, "Truck".
struct LiveStillView: View {
    let vehicle: Vehicle
    let state: VehicleState
    let summary: NowSummary
    /// The session is shown: charging, and in touch.
    let charging: Bool
    var session: LiveSession?
    var snapshot: NowSnapshot?
    var charge: ChargeBrief?
    var chargerTag: String?
    /// The open charge's stored samples, for the graph.
    var series: ChargeCurve.Series?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            problemsBox
            if charging {
                sessionCard
                batteryCard
                LiveTruckView(vehicle: vehicle, state: state, charging: true, small: true)
                truckCard
            } else {
                LiveTruckView(vehicle: vehicle, state: state, charging: false)
                batteryCard
                truckCard
            }
        }
    }

    @ViewBuilder private var problemsBox: some View {
        let wrong = LiveStillLogic.problems(state, charging: charging, model: vehicle.model)
        if !wrong.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
                ForEach(wrong, id: \.self) { Text($0).themeText(.value, color: Theme.estimate).fixedSize(horizontal: false, vertical: true) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(3 * Theme.unit)
            .background(RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous).fill(Theme.estimate.opacity(0.08)))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous).strokeBorder(Theme.estimate.opacity(0.4), lineWidth: 1))
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("live-problems")
        }
    }

    private var batteryCard: some View { facts("Battery and cabin", LiveStillLogic.batteryRows(state, vehicle: vehicle, charging: charging), id: "live-charging-card") }
    private var truckCard: some View { facts("Truck", LiveStillLogic.truckRows(state), id: "live-truck-card") }

    @ViewBuilder private func facts(_ title: String, _ rows: [LiveStillLogic.Row], id: String) -> some View {
        if !rows.isEmpty {
            ThemeSection(title: title) {
                ForEach(rows) { LiveFactRow(label: $0.label, value: $0.value) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(id)
        }
    }

    // MARK: The charging session

    private var sessionCard: some View {
        let stats = NowSlotModel.liveStats(summary: summary, snapshot: snapshot, session: session, charge: charge, clock: .now)
        let allEstimated = NowSlotModel.estimatedHeading(stats)
        let soc = (session?.socPct ?? 0) > 0 ? session?.socPct ?? 0 : summary.socPct ?? 0
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
                Text("Charging session").themeText(.label, color: Theme.accent)
                Spacer(minLength: 8)
                if let chargerTag { Text(chargerTag).themeText(.caption, color: Theme.textTertiary).accessibilityIdentifier("live-charger-tag") }
            }
            HStack(alignment: .bottom, spacing: 16) {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(NumberText.fixed(summary.chargePowerKw ?? session?.powerKw ?? 0, 1)).themeText(.hero, color: Theme.accent)
                    Text("kW").themeText(.subline, color: Theme.accent)
                }
                .accessibilityElement(children: .combine)
                socBar(soc: soc, target: summary.chargeTargetPct)
            }
            if allEstimated { Text("Estimated so far").themeText(.caption, color: Theme.textTertiary).accessibilityIdentifier("live-estimated") }
            LazyVGrid(columns: [GridItem(.flexible(), alignment: .topLeading), GridItem(.flexible(), alignment: .topLeading)], alignment: .leading, spacing: 10) {
                ForEach(stats) { figure($0, allEstimated: allEstimated) }
            }
            if let series, series.soc.count >= 2 {
                Text("This charge so far").themeText(.label)
                ChargeCurveView(series: series, startPct: series.soc.first?.value ?? soc, endPct: soc,
                                peakKw: max(snapshot?.charge?.peakKw ?? 0, summary.chargePowerKw ?? 0), plain: true)
            }
            if let session { energy(LiveStillLogic.energySplit(session)) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .themeCard()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-session-card")
    }

    private func socBar(soc: Double, target: Double?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text("\(Int(soc.rounded()))%").themeText(.caption, color: Theme.textSecondary)
                Spacer()
                if let target, target > 0 { (AppIcon.arrowTo.inText + Text(" \(Int(target.rounded()))%")).themeText(.caption, color: Theme.textSecondary) }
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(Theme.border)
                    Capsule().fill(Theme.accent).frame(width: geo.size.width * min(1, max(0, soc / 100)))
                    if let target, target > soc, target < 100 {
                        Rectangle().fill(Theme.accent).frame(width: 1, height: 10).offset(x: geo.size.width * target / 100)
                    }
                }
            }
            .frame(height: 6)
            if let target, target - soc >= 1 { Text("\(Int((target - soc).rounded()))% to target").themeText(.caption, color: Theme.textTertiary).padding(.top, 3) }
        }
        .accessibilityElement(children: .combine)
    }

    private func figure(_ s: NowSlotModel.Stat, allEstimated: Bool) -> some View {
        let mark = s.estimated && !allEstimated && s.label != "Cost so far"
        return VStack(alignment: .leading, spacing: 1) {
            Text(s.label).themeText(.caption, color: Theme.textSecondary)
            (Text(s.value) + Text(mark ? " est." : "").font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).foregroundColor(Theme.textTertiary))
                .themeText(.value)
            if let note = s.note { Text(note).themeText(.caption, color: Theme.textTertiary) }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(s.label), \(s.estimated ? "estimated " : "")\(s.value)\(s.note.map { ", \($0)" } ?? "")")
    }

    @ViewBuilder private func energy(_ parts: [(name: String, kwh: Double)]) -> some View {
        if !parts.isEmpty {
            let colors = ["Battery": Theme.accent, "Heat/cool": Theme.estimate, "Outlets": Theme.tripBack, "Other": Theme.textTertiary]
            let total = parts.reduce(0) { $0 + $1.kwh }
            VStack(alignment: .leading, spacing: 4) {
                Text("Where the energy went").themeText(.label)
                GeometryReader { geo in
                    HStack(spacing: 1) {
                        ForEach(parts, id: \.name) { p in
                            (colors[p.name] ?? Theme.textTertiary).frame(width: max(3, (geo.size.width - CGFloat(parts.count - 1)) * p.kwh / total))
                        }
                    }
                }
                .frame(height: 8)
                .clipShape(Capsule())
                .accessibilityHidden(true)
                ThemeFlow(spacing: 12, rowSpacing: 2) {
                    ForEach(Array(parts.enumerated()), id: \.element.name) { i, p in
                        HStack(spacing: 5) {
                            Circle().fill(colors[p.name] ?? Theme.textTertiary).frame(width: 8, height: 8)
                            Text("\(p.name) \(NumberText.fixed(p.kwh, 1))\(i == parts.count - 1 ? " kWh" : "")").themeText(.caption, color: Theme.textSecondary)
                        }
                    }
                }
            }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("live-energy-split")
        }
    }
}

/// A label at the left and its value at the right.
struct LiveFactRow: View {
    let label: String
    let value: String
    var note: String?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label).themeText(.value, color: Theme.textSecondary)
            Spacer(minLength: 0)
            VStack(alignment: .trailing, spacing: 1) {
                Text(value).themeText(.value)
                if let note { Text(note).themeText(.caption, color: Theme.textTertiary) }
            }
            .multilineTextAlignment(.trailing)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Rivian's own side picture of this truck with whatever is open outlined and named above it, the tire pressures under the wheels, and one
/// line saying what is shut. Without a picture the same figures are plain rows: nothing is drawn in its place. What is open or unlocked is
/// also said in the box at the top of the page.
struct LiveTruckView: View {
    let vehicle: Vehicle
    let state: VehicleState
    let charging: Bool
    var small = false
    @Environment(\.colorScheme) private var scheme

    private struct Figures {
        let marks: [LiveStillLogic.Mark]
        let wheels: [TruckLogic.Wheel]
        let shut: String?
        let allShut: Bool
        var isEmpty: Bool { shut == nil && marks.isEmpty && wheels.isEmpty }
    }

    private var figures: Figures {
        let marks = LiveStillLogic.openMarks(state, model: vehicle.model)
        let line = LiveStillLogic.closureLine(state, model: vehicle.model)
        let allShut = line == LiveStillLogic.allShut
        // "Unlocked" is said at the top of the page; what is shut is still worth saying under the truck.
        let shut = allShut ? line : (line == nil || line == "Unlocked") && marks.isEmpty ? LiveStillLogic.knownShut(state, model: vehicle.model) : nil
        return Figures(marks: marks, wheels: (TruckLogic.wheels(state) ?? []).filter { $0.psi != nil }, shut: shut, allShut: allShut)
    }

    var body: some View {
        let f = figures
        if f.isEmpty {
            EmptyView()
        } else if let url = LiveStillLogic.sidePicture(vehicle.images, light: scheme == .light) {
            LoadedPicture(url: url) { phase in
                switch phase {
                case .loaded(let image): picture(f, image: image)
                case .failed: rows(f)
                case .loading: picture(f, image: nil)
                }
            }
        } else {
            rows(f)
        }
    }

    private func picture(_ f: Figures, image: Image?) -> some View {
        let shape = LiveStillLogic.shape(vehicle.model)
        let names = LiveStillLogic.names(f.marks, shape: shape)
        let head = names.map(\.row).max().map { CGFloat($0 + 1) * LiveStillLogic.nameRow + 6 } ?? 0
        let view = CGRect(x: shape.crop.minX, y: shape.crop.minY - head, width: shape.crop.width, height: shape.crop.height + head)
        return VStack(spacing: 4) {
            Color.clear
                .aspectRatio(view.width / view.height, contentMode: .fit)
                .overlay { GeometryReader { geo in drawing(f, image: image, shape: shape, names: names, view: view, k: geo.size.width / view.width) } }
                .clipped()
            if !f.wheels.isEmpty {
                if let wheels = shape.wheels { underWheels(f.wheels, wheels: wheels, view: view) } else { tireRows(f.wheels) }
            }
            // Centred under the picture, as the web's; in the card without one it starts where the rows do.
            if let shut = f.shut { closures(shut, allShut: f.allShut).multilineTextAlignment(.center) }
        }
        .frame(maxWidth: small ? 320 : 440)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-truck-view")
    }

    private func drawing(_ f: Figures, image: Image?, shape: LiveStillLogic.Shape, names: [LiveStillLogic.Name], view: CGRect, k: CGFloat) -> some View {
        func at(_ p: CGPoint) -> CGPoint { CGPoint(x: (p.x - view.minX) * k, y: (p.y - view.minY) * k) }
        var outlines = Path()
        for m in f.marks {
            guard let part = shape.parts[m.key] else { continue }
            outlines.addLines(part.map(at))
            outlines.closeSubpath()
        }
        let row = LiveStillLogic.nameRow
        return ZStack(alignment: .topLeading) {
            image?.resizable()
                .frame(width: LiveStillLogic.pictureSize.width * k, height: LiveStillLogic.pictureSize.height * k)
                .offset(x: -view.minX * k, y: -view.minY * k)
            outlines.fill(Theme.estimate.opacity(0.4))
            outlines.stroke(Theme.estimate, style: StrokeStyle(lineWidth: 4 * k, lineJoin: .round))
            Path { p in
                for n in names {
                    guard let top = n.top else { continue }
                    p.move(to: CGPoint(x: (n.at - view.minX) * k, y: (CGFloat(n.row + 1) * row - 6) * k))
                    p.addLine(to: at(CGPoint(x: n.x, y: top)))
                }
            }
            .stroke(Theme.estimate, lineWidth: 1)
            if charging, let port = shape.port {
                Circle().fill(Theme.accent).frame(width: 34 * k, height: 34 * k)
                    .overlay { AppIconView(.charging, size: 28 * k, relativeTo: nil, on: true).foregroundStyle(Color.black) }
                    .position(at(port))
            }
            ForEach(names, id: \.text) { n in
                Text(n.text).font(Theme.sans(ThemeTokens.typeCaption, .medium, relativeTo: .caption)).foregroundStyle(Theme.estimate).fixedSize()
                    .position(x: (n.at - view.minX) * k, y: (CGFloat(n.row) * row + row / 2 - 6) * k)
            }
        }
        .frame(width: view.width * k, height: view.height * k, alignment: .topLeading)
        // The names are placed by the picture's size, so they keep theirs; the box at the top of the page says the same at the reader's size.
        .dynamicTypeSize(.large)
        .accessibilityHidden(true)
    }

    private func pair(_ wheels: [TruckLogic.Wheel], _ row: String) -> [TruckLogic.Wheel] {
        wheels.filter { $0.label.hasPrefix(row) }.sorted { $0.label < $1.label }
    }

    private func figure(_ w: TruckLogic.Wheel) -> some View {
        (Text(w.label.hasSuffix("left") ? "L " : "R ").foregroundColor(Theme.textTertiary)
            + Text("\(Int((w.psi ?? 0).rounded()))").foregroundColor(w.low || w.rivianLow ? Theme.estimate : Theme.textPrimary))
            .font(Theme.sans(ThemeTokens.typeValue, .medium, relativeTo: .body)).monospacedDigit()
            .accessibilityLabel("\(w.label) tire, \(Int((w.psi ?? 0).rounded())) psi\(w.low || w.rivianLow ? ", low" : "")")
    }

    /// Each axle's pair centred under its own wheel: the front at the left, as the picture stands.
    private func underWheels(_ all: [TruckLogic.Wheel], wheels: (front: CGFloat, rear: CGFloat), view: CGRect) -> some View {
        let columns = [("Front", wheels.front), ("Rear", wheels.rear)]
        // The hidden pair gives the strip its height at any text size.
        return axle("Front", all).frame(maxWidth: .infinity).hidden()
            .overlay {
                GeometryReader { geo in
                    ForEach(columns, id: \.0) { row, x in
                        if !pair(all, row).isEmpty {
                            axle(row, all).fixedSize().position(x: (x - view.minX) / view.width * geo.size.width, y: geo.size.height / 2)
                        }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("live-tires")
    }

    private func axle(_ row: String, _ all: [TruckLogic.Wheel]) -> some View {
        VStack(spacing: 2) {
            Text("\(row) tires, psi").themeText(.caption, color: Theme.textTertiary)
            HStack(spacing: 10) { ForEach(pair(all, row).isEmpty ? all : pair(all, row)) { figure($0) } }
        }
    }

    private func tireRows(_ all: [TruckLogic.Wheel]) -> some View {
        VStack(spacing: 8) {
            ForEach(["Front", "Rear"], id: \.self) { row in
                if !pair(all, row).isEmpty {
                    HStack(alignment: .firstTextBaseline) {
                        Text("\(row) tires, psi").themeText(.value, color: Theme.textSecondary)
                        Spacer(minLength: 8)
                        HStack(spacing: 10) { ForEach(pair(all, row)) { figure($0) } }
                    }
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-tires")
    }

    private func closures(_ line: String, allShut: Bool) -> some View {
        Text(line).themeText(.value, color: allShut ? Theme.accent : Theme.textBody)
            .accessibilityIdentifier("live-closures")
    }

    private func rows(_ f: Figures) -> some View {
        ThemeSection(title: "Tires and doors") {
            if !f.wheels.isEmpty { tireRows(f.wheels) }
            ForEach(LiveStillLogic.named(f.marks), id: \.name) { m in
                HStack(alignment: .firstTextBaseline) {
                    Text(m.name).themeText(.value, color: Theme.textSecondary)
                    Spacer(minLength: 8)
                    Text("Open").themeText(.value, color: Theme.estimate)
                }
                .accessibilityElement(children: .combine)
            }
            if let shut = f.shut { closures(shut, allShut: f.allShut).frame(maxWidth: .infinity, alignment: .leading) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("live-truck-rows")
    }
}
