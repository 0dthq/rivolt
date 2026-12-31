import SwiftUI
import WidgetKit

/// The widgets' views, shared by the widget extension and (for CI renders) the app's tests.
/// Read-only: no buttons and no intents; a tap just opens the app.
struct NowWidgetEntryView: View {
    let entry: NowEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        NowWidgetView(entry: entry, family: family)
    }
}

struct NowWidgetView: View {
    let entry: NowEntry
    let family: WidgetFamily

    var body: some View {
        if WidgetGate.locks(family, proLocked: entry.proLocked) {
            PlaceholderView(text: "More widgets are Rivolt Pro", family: family)
        } else {
            switch entry.content {
            case .signedOut:
                PlaceholderView(text: "Open Rivolt to sign in", family: family)
            case .unavailable:
                PlaceholderView(text: "No data yet. Open Rivolt.", family: family)
            case .data(let s):
                switch family {
                case .accessoryCircular: CircularView(snapshot: s, at: entry.date)
                case .accessoryRectangular: RectangularView(snapshot: s, at: entry.date)
                case .accessoryInline: InlineView(snapshot: s, at: entry.date)
                case .systemMedium: MediumView(snapshot: s, at: entry.date)
                default: SmallView(snapshot: s, at: entry.date)
                }
            }
        }
    }
}

/// The figures' words, shared by every family.
struct WidgetWords {
    let s: WidgetSnapshot

    var month: String { s.month.formatted(.dateTime.month(.wide)) }
    /// No charge of the month has a price: a total of zero would say it was free.
    var noPrice: Bool { s.spend == 0 && s.unpriced }
    var total: String { noPrice ? "No price" : NumberText.money(s.spend, s.currency, digits: 0) }
    var charging: String {
        guard s.miles > 0 else { return "charging" }
        let metric = DisplayUnits.distanceMetric
        let distance = (metric ? s.miles * 1.609344 : s.miles).formatted(.number.precision(.fractionLength(0)).rounded(rule: .toNearestOrAwayFromZero))
        return "charging · \(distance) \(metric ? "km" : "mi")"
    }
    /// The Lock Screen's first line: the month and what its charging came to ("Charging $71" read as charging right now).
    var lockTitle: String { noPrice ? "\(month): no price" : "\(month) \(total)" }
    var gas: String? { s.gasSaved.map { "\(NumberText.money($0, s.currency, digits: 0)) less than gas" } }
    var perDistance: String? {
        guard !s.unpriced, let perMile = s.costPerMile, perMile > 0 else { return nil }
        let metric = DisplayUnits.distanceMetric
        let value = metric ? perMile / 1.609344 : perMile
        let money = s.currency.uppercased() == "USD" && value < 1
            ? "\(NumberText.fixed(value * 100, 1))¢" : NumberText.money(value, s.currency, digits: 2)
        return "\(money) a \(metric ? "km" : "mile")"
    }
    var lastCost: String? {
        s.last.map { c in c.cost.map { NumberText.money($0, s.currency, digits: 2) } ?? "No price" }
    }
    var lastDetail: String? {
        s.last.map { "\(NumberText.fixed($0.kwh, 1)) kWh \($0.atHome ? "at home" : $0.fast ? "fast charging" : "added")" }
    }
    var split: String? {
        guard s.homeSpend > 0 || s.fastSpend > 0 else { return nil }
        var out: [String] = []
        if s.homeSpend > 0 { out.append("Home \(NumberText.money(s.homeSpend, s.currency, digits: 0))") }
        if s.fastSpend > 0 { out.append("Fast \(NumberText.money(s.fastSpend, s.currency, digits: 0))") }
        return out.joined(separator: " · ")
    }

    func spoken(at date: Date) -> String {
        // "This month" only while it still is: old figures can be last month's.
        let what = Calendar.current.isDate(s.month, equalTo: date, toGranularity: .month) ? "This month's charging cost, \(month)" : "\(month) charging cost"
        var parts = [noPrice ? "\(what), no price yet" : "\(what), \(total)"]
        if let gas { parts.append(gas) }
        if s.isStale(at: date) { parts.append(s.ageText(at: date)) }
        return parts.joined(separator: ", ")
    }
}

/// The home-screen widgets' background: the web's Now hero (the card over the page, with its light pool in the top
/// left). Also used by the CI renders, which draw outside a widget.
struct NowWidgetBackground: View {
    var body: some View {
        ZStack {
            Theme.background
            Theme.card.opacity(0.6)
            RadialGradient(colors: [Theme.heroTint, .clear], center: UnitPoint(x: 0.14, y: 0), startRadius: 0, endRadius: 200)
        }
    }
}

private func caption(_ text: String) -> some View {
    Text(text)
        .font(Theme.sans(ThemeTokens.typeLabelSize, .medium))
        .textCase(.uppercase)
        .tracking(ThemeTokens.typeLabelTracking * ThemeTokens.typeLabelSize)
        .foregroundStyle(Theme.textTertiary)
}

private func amount(_ text: String, size: Double) -> some View {
    Text(text)
        .font(Theme.sans(size, .semibold))
        .monospacedDigit()
        .tracking(ThemeTokens.typeNumberTracking * size)
        .foregroundStyle(Theme.textPrimary)
        .lineLimit(1)
        .minimumScaleFactor(0.6)
}

private func line(_ text: String, _ color: Color = Theme.textSecondary) -> some View {
    Text(text)
        .font(Theme.sans(ThemeTokens.typeSubline))
        .monospacedDigit()
        .foregroundStyle(color)
        .lineLimit(1)
        .minimumScaleFactor(0.8)
}

private struct SmallView: View {
    let snapshot: WidgetSnapshot
    let at: Date

    var body: some View {
        let words = WidgetWords(s: snapshot)
        VStack(alignment: .leading, spacing: Theme.unit) {
            caption(words.month)
            amount(words.total, size: 34)
            line("charging")
            Spacer(minLength: 0)
            if snapshot.isStale(at: at) {
                line(snapshot.ageText(at: at), Theme.estimate)
            } else {
                if let gas = words.gas { line(gas, Theme.accent) }
                if let per = words.perDistance { line(per) }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken(at: at))
    }
}

private struct MediumView: View {
    let snapshot: WidgetSnapshot
    let at: Date

    var body: some View {
        let words = WidgetWords(s: snapshot)
        HStack(alignment: .top, spacing: 4 * Theme.unit) {
            VStack(alignment: .leading, spacing: Theme.unit) {
                caption(words.month)
                amount(words.total, size: 34)
                line(words.charging)
                Spacer(minLength: 0)
                if snapshot.isStale(at: at) {
                    line(snapshot.ageText(at: at), Theme.estimate)
                } else if let gas = words.gas {
                    line(gas, Theme.accent)
                } else if let per = words.perDistance {
                    line(per)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            Rectangle().fill(Theme.border).frame(width: 1)
            VStack(alignment: .leading, spacing: Theme.unit) {
                caption("Last charge")
                if let cost = words.lastCost, let detail = words.lastDetail {
                    amount(cost, size: 24)
                    line(detail)
                } else {
                    line("None this month")
                }
                Spacer(minLength: 0)
                if let split = words.split {
                    line(split)
                    SplitBar(home: snapshot.homeSpend, fast: snapshot.fastSpend)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([words.spoken(at: at), words.lastCost.map { "last charge \($0)" }].compactMap { $0 }.joined(separator: ", "))
    }
}

/// Home against fast charging, in the chart colours the app uses for them.
private struct SplitBar: View {
    let home: Double
    let fast: Double

    var body: some View {
        GeometryReader { g in
            let total = home + fast
            HStack(spacing: home > 0 && fast > 0 ? 2 : 0) {
                if home > 0 { Capsule().fill(Theme.home).frame(width: max(0, (g.size.width - 2) * home / total)) }
                if fast > 0 { Capsule().fill(Theme.fastFill) }
            }
        }
        .frame(height: 6)
    }
}

private struct CircularView: View {
    let snapshot: WidgetSnapshot
    let at: Date

    var body: some View {
        let words = WidgetWords(s: snapshot)
        VStack(spacing: 0) {
            AppIconView(.charging, size: 13, relativeTo: .caption2, on: true)
            Text(words.noPrice ? "–" : words.total)
                .font(Theme.sans(ThemeTokens.typeValue, .semibold))
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.5)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .opacity(snapshot.isStale(at: at) ? 0.5 : 1)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken(at: at))
    }
}

private struct RectangularView: View {
    let snapshot: WidgetSnapshot
    let at: Date

    var body: some View {
        let words = WidgetWords(s: snapshot)
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 3) {
                AppIconView(.charging, size: 13, relativeTo: .caption2, on: true)
                Text(words.lockTitle).font(Theme.sans(ThemeTokens.typeValue, .semibold)).monospacedDigit()
                    .lineLimit(1).minimumScaleFactor(0.7)
            }
            if let second = words.gas ?? words.perDistance { Text(second).font(Theme.sans(ThemeTokens.typeSubline)).lineLimit(1) }
            // The third line: how old the figures are when they are, else the cost per distance if the second line isn't it.
            if let third = snapshot.isStale(at: at) ? snapshot.ageText(at: at) : words.gas.flatMap({ _ in words.perDistance }) {
                Text(third).font(Theme.sans(ThemeTokens.typeCaption)).lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(words.spoken(at: at))
    }
}

private struct InlineView: View {
    let snapshot: WidgetSnapshot
    let at: Date

    var body: some View {
        let words = WidgetWords(s: snapshot)
        Label { Text("\(words.lockTitle)\(snapshot.isStale(at: at) ? " (old)" : "")") } icon: { AppIconView(.charging, size: 17, on: true) }
            .accessibilityLabel(words.spoken(at: at))
    }
}

private struct PlaceholderView: View {
    let text: String
    let family: WidgetFamily

    var body: some View {
        // The round lock-screen widget is too small for words: the icon, with the words for VoiceOver.
        if family == .accessoryCircular {
            AppIconView(.vehicleCharging, size: 26, relativeTo: .title2)
                .foregroundStyle(Theme.textSecondary)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel(text)
        } else {
            wordsView
        }
    }

    private var wordsView: some View {
        Label {
            Text(text)
        } icon: {
            AppIconView(.vehicleCharging, size: 18, relativeTo: .subheadline).foregroundStyle(family == .accessoryInline ? Theme.textSecondary : Theme.brandMark)
        }
            .font(family == .accessoryInline ? .body : Theme.sans(ThemeTokens.typeSubline, .medium))
            .foregroundStyle(Theme.textSecondary)
            .multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .center)
    }
}
