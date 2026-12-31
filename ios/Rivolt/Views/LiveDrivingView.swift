import Charts
import SwiftUI

/// What the Live page says about a drive (design_preview key ios_live_v2): the web's `LiveDriving`.
enum LiveDrivingLogic {
    static let feetPerMetre = 3.2808399
    static let milesPerKm = 0.6213711922

    /// "every mile", not "every 1 miles".
    static func efficiencyTitle(size: Double, metric: Bool) -> String {
        let unit = metric ? "km" : "mi"
        let piece = size == 1 ? (metric ? "km" : "mile") : "\(NumberText.fixed(size, size == size.rounded() ? 0 : 1)) \(metric ? "km" : "miles")"
        return "Efficiency every \(piece), \(unit)/kWh"
    }

    /// A drive on record counts too (a short stop keeps it open), but never over a charge.
    static func isDriving(kind: NowSnapshot.State, hasDrive: Bool) -> Bool { kind == .driving || (hasDrive && kind != .charging) }

    static func arrival(_ a: LiveDestination.Arrival?) -> String? {
        a.map { $0.lowPct == $0.highPct ? "\($0.lowPct)%" : "\($0.lowPct) to \($0.highPct)%" }
    }

    static func nextStop(_ s: LiveDestination.Stop?, metric: Bool) -> String? {
        guard let s else { return nil }
        guard let mi = s.miles, mi.isFinite else { return "Next stop: \(s.name)" }
        let v = metric ? mi / milesPerKm : mi
        return "Next stop: \(s.name), \(NumberText.fixed(v, mi < 20 ? 1 : 0)) \(metric ? "km" : "mi")"
    }

    /// Past the last stretch: the way still ahead is shorter than the way driven, so the map frames what is ahead.
    static func nearEnd(milesLeft: Double?, driven: Double?) -> Bool {
        guard let milesLeft, let driven else { return false }
        return milesLeft < driven
    }

    struct Fact: Equatable {
        let label: String
        let value: String
        var note: String? = nil
    }

    static func facts(_ s: VehicleState, drive: LiveDrive?) -> [Fact] {
        var out: [Fact] = []
        if let cost = drive?.estimatedCost, cost > 0 {
            out.append(Fact(label: "Cost so far", value: NumberText.money(cost, drive?.estimatedCurrency ?? "USD"), note: "estimate, at your home rate"))
        }
        if let c = s.packTempAvgC, c.isFinite, c != 0 { out.append(Fact(label: "Battery temperature", value: NowComfort.wholeDegrees(celsius: c))) }
        if s.trailerState == "present" { out.append(Fact(label: "Trailer", value: "Connected")) }
        // The Now card does not show it while driving.
        if let avg = drive?.avgSpeedMph, avg > 0 { out.append(Fact(label: "Average speed", value: NowFormat.speed(mph: avg))) }
        return out
    }

    /// Said quietly under the rest.
    static func also(_ s: VehicleState, metric: Bool) -> String? {
        var out: [String] = []
        if let mode = s.driveMode, !mode.isEmpty { out.append(NowSlotModel.driveModeWords(mode)) }
        if let h = LiveStillLogic.heading(s.headingDeg) { out.append("Heading \(h)") }
        if let m = s.altitudeM, m.isFinite, m != 0 {
            out.append("Altitude \(Int((metric ? m : m * feetPerMetre).rounded()).formatted(.number.locale(Locale(identifier: "en_US")))) \(metric ? "m" : "ft")")
        }
        if let driver = s.activeDriverName?.trimmingCharacters(in: .whitespaces), !driver.isEmpty { out.append("Driver \(driver)") }
        return out.isEmpty ? nil : out.joined(separator: " · ")
    }

    struct Climb: Equatable, Identifiable {
        let at: Date
        let height: Double
        var id: Date { at }
    }

    static func climb(_ rows: [DriveSample], metric: Bool) -> [Climb] {
        rows.compactMap { r in r.altitudeM.map { Climb(at: r.at, height: metric ? $0 : $0 * feetPerMetre) } }
    }

    static func pieces(_ d: LiveDrive?, metric: Bool) -> LiveDrive.Pieces? {
        guard let p = metric ? d?.efficiency?.km : d?.efficiency?.mi, p.values.count > 1, p.size > 0 else { return nil }
        return p
    }

    private static func real(_ lat: Double, _ lon: Double) -> Bool { lat.isFinite && lon.isFinite && (lat != 0 || lon != 0) && abs(lat) <= 90 && abs(lon) <= 180 }

    /// The stored samples' way, then the state's own fix, which is newer: the truck is the last point.
    static func trail(_ rows: [DriveSample], truck: (lat: Double, lon: Double)?) -> [DriveRoute.Point] {
        var out = rows.filter { real($0.lat, $0.lon) }.map { DriveRoute.Point(lat: $0.lat, lon: $0.lon) }
        if let truck, real(truck.lat, truck.lon) { out.append(DriveRoute.Point(lat: truck.lat, lon: truck.lon)) }
        return out
    }
}

/// The Live page while driving: the map leads, then only what the Now card does not show, in the web's order. Only values that exist are
/// shown. No Rivian call of its own: the stored samples and what the screen already read.
struct LiveDrivingView: View {
    let vehicle: Vehicle
    let state: VehicleState
    let liveDrive: LiveDrive?
    let destination: LiveDestination?
    /// The truck is out of signal since then: drawn up to there, and no arrival or next stop is promised.
    var lostAt: Date? = nil

    @Environment(\.tabActive) private var tabActive
    @Environment(\.scenePhase) private var scenePhase
    @Environment(AppState.self) private var appState: AppState?
    @State private var rows: [DriveSample] = []
    @State private var rowsStart: Date?

    static let refresh = 20.0
    static let limit = 2000

    private var metric: Bool { NowFormat.usesMetric }
    private var samples: [DriveSample] { rowsStart == liveDrive?.startedAt ? LostContact.upToLastSeen(rows, until: lostAt) : [] }

    var body: some View {
        let trail = LiveDrivingLogic.trail(samples, truck: state.coordinate)
        let arrival = lostAt == nil ? LiveDrivingLogic.arrival(destination?.arrival) : nil
        let stop = lostAt == nil ? LiveDrivingLogic.nextStop(destination?.nextStop, metric: metric) : nil
        let climb = LiveDrivingLogic.climb(samples, metric: metric)
        let pieces = LiveDrivingLogic.pieces(liveDrive, metric: metric)
        let low = LiveStillLogic.tireWarnings(state)
        let facts = LiveDrivingLogic.facts(state, drive: liveDrive)
        let lead = !trail.isEmpty || arrival != nil || stop != nil
        VStack(alignment: .leading, spacing: 12) {
            if !lead, climb.count < 2, pieces == nil, low.isEmpty, facts.isEmpty {
                Text("This drive shows here as it goes.").themeText(.value, color: Theme.textSecondary)
                    .frame(maxWidth: .infinity, alignment: .leading).themeCard()
                    .accessibilityIdentifier("live-waiting")
            }
            if lead { leadCard(trail: trail, arrival: arrival, stop: stop) }
            if climb.count > 1 { elevation(climb) }
            if let pieces { efficiency(pieces) }
            if !low.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(low, id: \.self) { Text($0).themeText(.value, color: Theme.estimate) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .themeCard()
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("live-low-tire")
            }
            if !facts.isEmpty { thisDrive(facts) }
            if let also = LiveDrivingLogic.also(state, metric: metric) {
                Text(also).themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("live-also")
            }
        }
        .task(id: "\(liveDrive?.startedAt?.timeIntervalSince1970 ?? 0)|\(tabActive)|\(scenePhase == .active)") {
            guard tabActive, scenePhase == .active, let start = liveDrive?.startedAt, let client = appState?.client else { return }
            while !Task.isCancelled {
                // A failed read keeps what is drawn.
                if let read = try? await client.driveSamples(since: start.addingTimeInterval(-60), until: Date.now.addingTimeInterval(60), vehicleID: vehicle.id, limit: Self.limit) {
                    rows = read.filter { $0.at >= start.addingTimeInterval(-60) }.sorted { $0.at < $1.at }
                    rowsStart = start
                }
                try? await Task.sleep(for: .seconds(Self.refresh))
            }
        }
    }

    private func leadCard(trail: [DriveRoute.Point], arrival: String?, stop: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if !trail.isEmpty {
                LiveDriveMap(trail: trail, destination: destination, nearEnd: LiveDrivingLogic.nearEnd(milesLeft: destination?.milesLeft, driven: liveDrive?.distanceMi))
            }
            if let arrival {
                (Text("About \(arrival) ").font(Theme.sans(ThemeTokens.typeTitle, .semibold, relativeTo: .title3)).foregroundColor(Theme.accent)
                    + Text("on arrival, estimate").font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body)).foregroundColor(Theme.textSecondary))
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("live-arrival")
            }
            if let stop {
                Text(stop).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("live-next-stop")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .themeCard()
    }

    private func elevation(_ climb: [LiveDrivingLogic.Climb]) -> some View {
        let unit = metric ? "m" : "ft"
        let low = climb.map(\.height).min() ?? 0, high = climb.map(\.height).max() ?? 0
        // Flat ground is a line across the middle, not noise blown up to the whole height.
        let pad = max((high - low) * 0.1, 10)
        return ThemeSection(title: "Elevation, \(unit)") {
            Chart(climb) { p in
                AreaMark(x: .value("Time", p.at), yStart: .value("Base", low - pad), yEnd: .value("Elevation", p.height))
                    .foregroundStyle(Theme.drive.opacity(0.18))
                LineMark(x: .value("Time", p.at), y: .value("Elevation", p.height))
                    .foregroundStyle(Theme.drive).lineStyle(StrokeStyle(lineWidth: 1.4))
            }
            .chartYScale(domain: (low - pad)...(high + pad))
            .chartYAxis { AxisMarks(values: .automatic(desiredCount: 2)) }
            .chartXAxis { AxisMarks(values: .automatic(desiredCount: 3)) { AxisValueLabel(format: .dateTime.hour().minute()) } }
            .frame(height: 130)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Elevation over this drive: from \(Int(low.rounded())) to \(Int(high.rounded())) \(unit)")
            .accessibilityIdentifier("live-elevation")
        }
    }

    /// One bar of the efficiency chart. The chart's numbers are worked out here, typed, one at a time: the older Xcode on GitHub
    /// gives up on them when they stand inside the chart.
    private struct Bar: Identifiable {
        let id: Int
        let from: Double
        let to: Double
        let value: Double
    }

    private func bars(_ p: LiveDrive.Pieces) -> [Bar] {
        let gap: Double = p.size * 0.1
        var out: [Bar] = []
        for (i, v) in p.values.enumerated() {
            let start: Double = Double(i) * p.size
            let end: Double = start + p.size
            out.append(Bar(id: i, from: start + gap, to: end - gap, value: v ?? 0))
        }
        return out
    }

    private func spoken(_ p: LiveDrive.Pieces, unit: String) -> String {
        var parts: [String] = []
        for (i, v) in p.values.enumerated() {
            let from: String = NumberText.fixed(Double(i) * p.size, 0)
            let to: String = NumberText.fixed(Double(i + 1) * p.size, 0)
            let reading: String = v.map { NumberText.fixed($0, 1) } ?? "no reading"
            parts.append("\(from) to \(to) \(unit): \(reading)")
        }
        return "Efficiency along this drive. " + parts.joined(separator: ", ")
    }

    private func efficiency(_ p: LiveDrive.Pieces) -> some View {
        let unit: String = metric ? "km" : "mi"
        return ThemeSection(title: LiveDrivingLogic.efficiencyTitle(size: p.size, metric: metric)) {
            efficiencyChart(p)
                .frame(height: 130)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken(p, unit: unit))
                .accessibilityIdentifier("live-efficiency")
        }
    }

    private func efficiencyChart(_ p: LiveDrive.Pieces) -> some View {
        let end: Double = Double(p.values.count) * p.size
        var marks: [Double] = []
        for i in stride(from: 0, through: p.values.count, by: 2) { marks.append(Double(i) * p.size) }
        return Chart(bars(p)) { bar in
            RectangleMark(xStart: .value("From", bar.from), xEnd: .value("To", bar.to), yStart: .value("Base", 0.0), yEnd: .value("Efficiency", bar.value))
                .foregroundStyle(Theme.accent)
        }
        .chartXScale(domain: 0.0...end)
        .chartXAxis { AxisMarks(values: marks) { AxisValueLabel() } }
        .chartYAxis { AxisMarks(values: .automatic(desiredCount: 3)) }
    }

    private func thisDrive(_ facts: [LiveDrivingLogic.Fact]) -> some View {
        ThemeSection(title: "This drive") {
            VStack(spacing: 12) {
                ForEach(facts, id: \.label) { f in
                    HStack(alignment: .firstTextBaseline, spacing: 12) {
                        Text(f.label).themeText(.value, color: Theme.textSecondary)
                        Spacer(minLength: 0)
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(f.value).themeText(.value)
                            if let note = f.note { Text(note).themeText(.caption, color: Theme.textTertiary) }
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}
