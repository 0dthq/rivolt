import Charts
import SwiftUI

/// The Now page's charts for one month, as the web's: miles per day and the battery (SoC) trend with its charging and
/// driving bands and the charge limit. (Idle-awake time is the tile under the hero; the full per-day chart is on the
/// web's Truck page.) Read-only history from the account's own drives and charges; no locations.
struct ChartsSection: View {
    let model: ChartsModel
    let month: PeriodMonth
    /// The truck's charge limit, drawn as the dashed line on the battery chart.
    var limit: Double?
    var now: Date = .now
    var calendar: Calendar = .current

    private var useKm: Bool { NowFormat.usesMetric }
    private var distanceUnit: String { useKm ? "km" : "mi" }
    private var period: String { month.spokenTitle(calendar: calendar) }
    @ScaledMetric(relativeTo: .body) private var chartHeight: CGFloat = 160
    /// The day being read by a press and drag on the miles chart (the web's hover).
    @State private var selectedDate: Date?
    @State private var steppedTo: DayValue?


    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            milesCard
            levelCard
        }
    }

    // MARK: Miles per day

    private var days: [Date] { month.days(now: now, calendar: calendar) }

    private var miles: [DayValue] {
        guard let points = model.points else { return [] }
        let km = useKm
        return ChartMath.milesPerDay(points.drives, over: days, calendar: calendar)
            .map { DayValue(day: $0.day, value: km ? $0.value * 1.609344 : $0.value) }
    }

    private func milesSpoken(_ bars: [DayValue]) -> (label: String, value: String) {
        ChartMath.spokenDaily(title: "\(useKm ? "Kilometres" : "Miles") per day", period: period, bars: bars, calendar: calendar) {
            "\(Int($0.rounded())) \(useKm ? "kilometres" : "miles")"
        }
    }

    private var milesCard: some View {
        ThemeSection(title: "\(useKm ? "Kilometres" : "Miles") per day · \(month.title(calendar: calendar))") {
            // Worked out once per draw: "All time" is thousands of days, and asking again for every bar froze the app.
            let miles = self.miles
            let picked = ChartMath.inspectedDay(selectedDate, among: miles, calendar: calendar) ?? steppedTo
            let unit = distanceUnit
            let spoken = milesSpoken(miles)
            if model.points == nil {
                ChartEmpty(text: model.isLoading ? "Loading…" : "Couldn't load this chart.")
            } else if miles.allSatisfy({ $0.value == 0 }) {
                ChartEmpty(text: "No driving \(month.inPhrase(calendar: calendar)).")
            } else {
                // A round top and round ticks (0 · 200 · 400 · 600), not the data's own maximum split in halves (509 and 255).
                let axis = ChartMath.niceAxis(max: miles.map(\.value).max() ?? 1)
                let top = axis.top
                InspectReadout(text: picked.map { ChartMath.milesReadout($0, unit: unit, calendar: calendar) })
                Chart {
                    ForEach(miles) { d in
                        BarMark(x: .value("Day", d.day, unit: .day), y: .value(unit, d.value))
                            .foregroundStyle(LinearGradient(colors: [Theme.chartMilesBar, Theme.chartMilesBar.opacity(0.35)], startPoint: .top, endPoint: .bottom))
                            .cornerRadius(2)
                            .opacity(picked == nil || picked == d ? 1 : 0.45)
                    }
                }
                .chartScrub($selectedDate)
                .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .chartXScale(domain: month.range(calendar: calendar).since...month.range(calendar: calendar).until)
                .chartYScale(domain: 0...top)
                .chartYAxis {
                    AxisMarks(position: .leading, values: axis.ticks) { value in
                        AxisGridLine().foregroundStyle(Theme.border.opacity(0.55))
                        AxisValueLabel {
                            // No label on the baseline: its "0" would meet the first day's label in the corner.
                            if let v = value.as(Double.self), v > 0 { ChartAxisText(NumberText.fixed(v, 0)) }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks(values: month.axisDays(calendar: calendar)) { value in
                        AxisValueLabel(anchor: Self.axisAnchor(value.as(Date.self), of: month.allDays(calendar: calendar)), collisionResolution: .disabled) {
                            if let d = value.as(Date.self) { ChartAxisText(Self.dayLabel(d, calendar: calendar)) }
                        }
                    }
                }
                .frame(height: chartHeight)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(spoken.label)
                .accessibilityValue(picked.map { ChartMath.milesReadout($0, unit: useKm ? "kilometres" : "miles", calendar: calendar) } ?? spoken.value)
                // VoiceOver reads a day at a time: swipe up for the next day, down for the previous.
                .accessibilityAdjustableAction { direction in
                    steppedTo = ChartMath.steppedDay(from: picked, step: direction == .increment ? 1 : -1, among: miles)
                }
            }
        }
    }

    // MARK: Battery trend

    private var trend: [SocPoint] {
        guard let points = model.points else { return [] }
        return ChartMath.socTrend(drives: points.drives, charges: points.charges)
    }

    /// The battery chart: a soft band of each day's low to high with the end-of-day line over it (SocDailyChart). The limit
    /// is drawn only from its last change (today's on the current month, else the last known in the month shown).
    private var levelCard: some View {
        ThemeSection(title: "Battery (SoC) trend") {
            let days = SocDaily.days(drives: model.points?.drives ?? [], charges: model.points?.charges ?? [], calendar: calendar)
            if model.points == nil {
                ChartEmpty(text: model.isLoading ? "Loading…" : "Couldn't load this chart.")
            } else if trend.count < 2 {
                ChartEmpty(text: "Not enough drives or charges \(month.inPhrase(calendar: calendar)) yet.")
            } else {
                SocDailyChart(days: days, limit: limitSegment, month: month, calendar: calendar)
            }
        }
    }

    private var limitSegment: ChartMath.LimitStep? {
        let r = month.range(calendar: calendar)
        return ChartMath.limitSegment(model.points?.charges ?? [], from: r.since, to: r.until, now: now, live: limit)
    }

    /// "Oct 1", the day charts' day labels in the reader's language (the web's `dayName`).
    /// A date near an end of the plot starts or ends at its tick, so it does not run past the plot into the card's border; the others, and
    /// every date of a week, sit under their day.
    static func axisAnchor(_ day: Date?, of all: [Date]) -> UnitPoint {
        guard all.count > 8, let day, let i = all.firstIndex(of: day) else { return .top }
        return i < 2 ? .topLeading : i >= all.count - 3 ? .topTrailing : .top
    }

    static func dayLabel(_ day: Date, calendar: Calendar) -> String { SocDaily.dayLabel(day, calendar: calendar) }
}

/// An axis label of any chart: the one chart-axis size (`type.chartAxis`, the caption scale) in the secondary text colour. It does not
/// grow with Dynamic Type past the default: the numbers beside the data are not the data, and every chart is also read aloud as a
/// sentence.
struct ChartAxisLabel: View {
    let text: String
    let color: Color
    init(_ text: String, color: Color = Theme.textSecondary) { self.text = text; self.color = color }
    var body: some View {
        Text(text).font(Theme.sans(ThemeTokens.typeChartAxis, .regular, relativeTo: .caption2)).foregroundStyle(color)
            .dynamicTypeSize(...DynamicTypeSize.large)
    }
}

private typealias ChartAxisText = ChartAxisLabel

private struct ChartEmpty: View {
    let text: String
    var body: some View {
        Text(text).themeText(.subline)
            .frame(maxWidth: .infinity, minHeight: 60, alignment: .leading)
    }
}
