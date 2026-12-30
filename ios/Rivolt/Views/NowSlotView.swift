import SwiftUI

/// The slot under the gauge (see NowSlotModel). Parked: the map, then the weather as one row. Charging and driving: the big figure, then the
/// session or drive in a grid. Read-only. The card's VoiceOver text takes the slot's own words (`NowSlotModel.spoken`), so what is said is
/// what is shown.
struct NowSlotView: View {
    let model: NowSlotModel
    /// The charging graph's card (now_charge_graph): the session figures are quiet label and value rows, as the web's.
    var soft = false
    /// The parked graph is the card's content (now_parked_graph): the map gives way to one line saying where the truck is, none when it is not known.
    var noMap = false
    /// The bolt beside the big figure while power flows (design_preview charge_pulse); `.none` with the key off.
    var pulse: ChargePulse.State = .none
    /// Under the charging card's answer and graph: the session's figures only, quiet; the power and the time left are said above them.
    var statsOnly = false
    /// The answer-first cards, made to fit the screen: the charge's figures three across with the rate and the time as one small line; the
    /// parked place and the weather on one row.
    var compact = false

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        switch model.content {
        case .parked(let lat, let lon, let label, let weather):
            VStack(alignment: .leading, spacing: 12) {
                let oneRow = compact && noMap && model.place != nil && !typeSize.isAccessibilitySize
                if noMap {
                    if let place = model.place { placeLine(place, weather: oneRow ? weather : nil) }
                } else {
                    ParkedMap(lat: lat, lon: lon, label: label)
                }
                if !model.sleep.isEmpty { grid(model.sleep).accessibilityIdentifier("now-slot-asleep") }
                if let weather, !oneRow { weatherRow(weather) }
            }
            .accessibilityIdentifier("now-slot-parked")
        case .figures(_, _, _, _, let stats) where statsOnly && compact && !typeSize.isAccessibilitySize:
            chargeFigures(stats).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("now-slot-figures")
        case .figures(_, _, _, _, let stats) where statsOnly:
            softGrid(stats).frame(maxWidth: .infinity, alignment: .leading).accessibilityIdentifier("now-slot-figures")
        case .figures(let big, let unit, let sub, let small, let stats):
            VStack(alignment: .leading, spacing: soft ? 2 : 8) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(big).font(Theme.sans(soft ? ThemeTokens.typeTitle * 1.5 : ThemeTokens.typeHero, .semibold, relativeTo: .largeTitle)).foregroundStyle(Theme.textPrimary)
                    Text(unit).themeText(.value, color: Theme.textSecondary)
                    if pulse == .charging { PulseBolt(state: pulse) }
                    ForEach(model.chips, id: \.text) { chip($0) }
                }
                if let sub { Text(sub).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true) }
                if let small { Text(small).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
                if !stats.isEmpty { (soft ? AnyView(softGrid(stats)) : AnyView(grid(stats))).padding(.top, soft ? 6 : 4) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier("now-slot-figures")
        }
    }

    /// The place, and on the compact card the weather there on the same row: the temperature at the row's end, what the sky and the wind do
    /// as one quiet line under the place.
    private func placeLine(_ text: String, weather: NowSlotModel.Weather? = nil) -> some View {
        let more = [weather?.condition, weather?.wind].compactMap { $0 }.joined(separator: " · ")
        return HStack(spacing: 8) {
            Image(systemName: "mappin.and.ellipse").font(.caption).foregroundStyle(Theme.accent).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                Text(text).themeText(.value, color: Theme.textPrimary).lineLimit(1).truncationMode(.tail)
                if !more.isEmpty { Text(more).themeText(.caption, color: Theme.textSecondary).lineLimit(1).truncationMode(.tail) }
            }
            if let weather {
                Spacer(minLength: 8)
                if let symbol = weather.symbol { Image(systemName: symbol).font(.body).foregroundStyle(Theme.estimate).accessibilityHidden(true) }
                Text(weather.temp).font(Theme.sans(ThemeTokens.typeValue, .semibold, relativeTo: .body)).foregroundStyle(Theme.textPrimary).monospacedDigit().fixedSize()
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("now-parked-place")
    }

    private func chip(_ c: NowSlotModel.Chip) -> some View {
        Text(c.text).themeText(.caption, color: c.accent ? Theme.accent : Theme.textSecondary)
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Capsule().fill((c.accent ? Theme.accent : Theme.textSecondary).opacity(0.18)))
            .padding(.leading, 4)
    }

    /// The soft card's figures: a tight two-column grid of label-over-value cells. When every cell but the elapsed time is our own estimate one quiet heading says so, inside the
    /// grid (it wraps at any width and text size); in a mixed set only the derived cells carry a small "est." (the cost always keeps the word "estimate" and its source in its note). The truck's own figures never
    /// carry a mark. VoiceOver says "estimated" with each estimated value either way.
    private func softGrid(_ stats: [NowSlotModel.Stat]) -> some View {
        let all = NowSlotModel.estimatedHeading(stats)
        return VStack(alignment: .leading, spacing: 8) {
            if all { Text("Estimated so far").themeText(.label).accessibilityIdentifier("now-slot-estimated") }
            PairGrid(items: stats, spacing: 8) { s in statCell(s, all: all) }
        }
    }

    private func statCell(_ s: NowSlotModel.Stat, all: Bool) -> some View {
        let mark = !all && s.estimated && s.label != "Cost so far" ? "est." : nil
        return VStack(alignment: .leading, spacing: 1) {
            Text(s.label).themeText(.label).lineLimit(1)
            (Text(s.value).foregroundColor(Theme.textPrimary)
                + Text(mark.map { " \($0)" } ?? "").font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).foregroundColor(Theme.textTertiary))
                .font(Theme.sans(ThemeTokens.typeValue, .semibold, relativeTo: .body)).monospacedDigit().lineLimit(2).minimumScaleFactor(0.8)
            if let note = s.note { Text(note).themeText(.caption, color: Theme.textTertiary) }
        }
        .opacity(s.value.isEmpty ? 0 : 1)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(s.label), \(s.estimated ? "estimated " : "")\(SpokenText.words(s.value))\(s.note.map { ", \($0)" } ?? "")")
        .accessibilityIdentifier("now-slot-row-\(s.label)")
    }

    /// The charge's figures on the compact card: what was added and what it costs three across, and the rate and the time so far as one small
    /// line under them. The same figures and the same marks as the soft grid; nothing is left out.
    private func chargeFigures(_ stats: [NowSlotModel.Stat]) -> some View {
        let all = NowSlotModel.estimatedHeading(stats)
        let (cells, line) = NowSlotModel.compactFigures(stats, markEstimates: !all)
        return VStack(alignment: .leading, spacing: 6) {
            if all { Text("Estimated so far").themeText(.label).accessibilityIdentifier("now-slot-estimated") }
            HStack(alignment: .top, spacing: 8) {
                ForEach(cells, id: \.label) { s in statCell(s, all: all).frame(maxWidth: .infinity, alignment: .leading) }
            }
            if let line { Text(line.isEmpty ? " " : line).themeText(.subline, color: Theme.textSecondary).monospacedDigit().lineLimit(1).accessibilityIdentifier("now-slot-line") }
        }
    }

    /// The unkeyed card's figures: the same marks as the soft grid (one heading when all our own, else a small "est." on the derived cells; the cost keeps "estimate" in its note).
    private func grid(_ stats: [NowSlotModel.Stat]) -> some View {
        let all = NowSlotModel.estimatedHeading(stats)
        return VStack(alignment: .leading, spacing: 8) {
            if all { Text("Estimated so far").themeText(.label).accessibilityIdentifier("now-slot-estimated") }
            PairGrid(items: stats, spacing: 12) { s in
                let mark = !all && s.estimated && s.label != "Cost so far" ? "est." : nil
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.label).themeText(.label)
                    (Text(s.value).foregroundColor(Theme.textPrimary)
                        + Text(mark.map { " \($0)" } ?? "").font(Theme.sans(ThemeTokens.typeCaption, .regular, relativeTo: .caption)).foregroundColor(Theme.textTertiary))
                        .themeText(.title).lineLimit(2).minimumScaleFactor(0.7)
                    if let note = s.note { Text(note).themeText(.caption, color: Theme.textTertiary) }
                }
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(s.label), \(s.estimated ? "estimated " : "")\(SpokenText.words(s.value))\(s.note.map { ", \($0)" } ?? "")")
            }
        }
    }

    /// Temperature and sky left, wind right; stacked at accessibility sizes.
    private func weatherRow(_ w: NowSlotModel.Weather) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(alignment: .center, spacing: 12))
        return layout {
            HStack(spacing: 8) {
                if let symbol = w.symbol { Image(systemName: symbol).font(.title2).foregroundStyle(Theme.estimate).accessibilityHidden(true) }
                VStack(alignment: .leading, spacing: 2) {
                    Text(w.temp).themeText(.title)
                    if let c = w.condition { Text(c).themeText(.subline, color: Theme.textSecondary) }
                }
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
                if let wind = w.wind { Text(wind) }
            }
            .themeText(.subline, color: Theme.textSecondary)
            .multilineTextAlignment(typeSize.isAccessibilitySize ? .leading : .trailing)
        }
    }
}
