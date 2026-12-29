import SwiftUI

/// The period's road trips above the Activity list, each opening its whole-trip page (design key whole_trip). Without any there is nothing,
/// unless the person can make their own (design key own_trips).
struct RoadTripsSection: View {
    let list: RoadTripList
    /// These are from the last year of a longer period.
    let cut: Bool
    var calendar: Calendar = .current
    /// Not a link in the row: an own version takes the row's place while the trip's page is open, which must not close it.
    let onOpen: (String) -> Void
    /// Opens the screen that makes an own trip; nil where that is off.
    var onNew: (() -> Void)?
    @State private var all = false

    var body: some View {
        if !list.trips.isEmpty || onNew != nil {
            ThemeSection(title: "Road trips", action: onNew.map { ThemeSectionAction(label: "New road trip", id: "new-road-trip", run: $0) }) {
                if list.trips.isEmpty {
                    Text("None in this period. A road trip appears by itself after a longer drive with a fast charge, or you can make your own from any drives and charges.")
                        .themeText(.subline).fixedSize(horizontal: false, vertical: true)
                } else if cut { Text("From the last 12 months of this period.").themeText(.subline, color: Theme.textTertiary) }
                ForEach(Array((all ? list.trips : Array(list.trips.prefix(WholeTripLogic.listRows))).enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Divider().overlay(Theme.border) }
                    Button { onOpen(t.tripId) } label: {
                        RoadTripRow(trip: t, currency: list.currency, calendar: calendar)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("road-trip-\(t.tripId)")
                }
                ShowMore(all: $all, hidden: list.trips.count - WholeTripLogic.listRows)
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("road-trips")
        }
    }
}

private struct RoadTripRow: View {
    let trip: RoadTrip
    let currency: String
    let calendar: Calendar

    var body: some View {
        let cost = WholeTripLogic.listCost(trip, currency: currency)
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(trip.shownName ?? WholeTripLogic.dates(trip, calendar: calendar)).themeText(.value, color: Theme.textPrimary)
                Text(WholeTripLogic.listLine(trip, currency: currency, metric: NowFormat.usesMetric, calendar: calendar)).themeText(.subline)
            }
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 8)
            // The list doesn't say whether a zero is free or priced in another currency: the trip's page does.
            if trip.cost > 0, let text = cost.text {
                Text(text).themeText(.value, color: Theme.textBody).underline(cost.estimated, pattern: .dot).fixedSize()
            }
            RowChevron()
        }
        .padding(.vertical, Theme.unit)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

/// The mark of a row that opens something.
struct RowChevron: View {
    var body: some View {
        Image(systemName: "chevron.right").font(.system(size: ThemeTokens.typeCaption, weight: .semibold)).foregroundStyle(Theme.textTertiary)
            .accessibilityHidden(true)
    }
}

/// "Show 4 more" and back, under a list cut short; nothing when all of it shows.
struct ShowMore: View {
    @Binding var all: Bool
    let hidden: Int

    var body: some View {
        if hidden > 0 {
            Button(all ? "Show fewer" : "Show \(hidden) more") { all.toggle() }
                .font(Theme.sans(ThemeTokens.typeSubline, .medium, relativeTo: .subheadline))
                .foregroundStyle(Theme.textSecondary)
                .frame(minHeight: 32).contentShape(Rectangle())
        }
    }
}
