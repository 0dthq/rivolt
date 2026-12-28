import SwiftUI

/// The period's road trips above the Activity list, each opening its whole-trip page (design key whole_trip). Nothing when there are none.
struct RoadTripsSection: View {
    let list: RoadTripList
    /// These are from the last year of a longer period.
    let cut: Bool
    var vehicles: [Vehicle] = []
    var calendar: Calendar = .current
    var onRenamed: () -> Void = {}
    @State private var all = false

    var body: some View {
        if !list.trips.isEmpty {
            ThemeSection(title: "Road trips") {
                if cut { Text("From the last 12 months of this period.").themeText(.subline, color: Theme.textTertiary) }
                ForEach(Array((all ? list.trips : Array(list.trips.prefix(WholeTripLogic.listRows))).enumerated()), id: \.element.id) { i, t in
                    if i > 0 { Divider().overlay(Theme.border) }
                    NavigationLink {
                        WholeTripView(id: t.tripId, vehicles: vehicles, calendar: calendar, onRenamed: onRenamed)
                    } label: {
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
