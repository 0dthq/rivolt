import SwiftUI

/// Activity's Trips choice (design key whole_trip): every trip of the period, each opening its whole-trip page, and the way to make one
/// (design key own_trips).
struct RoadTripsList: View {
    /// nil until it is read.
    let list: RoadTripList?
    let failed: Bool
    /// These are from the last year of a longer period.
    let cut: Bool
    /// "in December 2026".
    let when: String
    var calendar: Calendar = .current
    /// Not a link in the row: an own version takes the row's place while the trip's page is open, which must not close it.
    let onOpen: (String) -> Void
    /// Opens the screen that makes an own trip; nil where that is off.
    var onNew: (() -> Void)?
    let onRetry: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let list {
                if list.trips.isEmpty {
                    Text("No trips \(when).").themeText(.value, color: Theme.textPrimary).accessibilityIdentifier("road-trips-none")
                    Text("A trip appears by itself after a longer drive with a fast charge\(onNew == nil ? "" : ", or you can make your own from any drives and charges").")
                        .themeText(.subline)
                }
                if cut { Text("From the last 12 months of this period.").themeText(.subline, color: Theme.textTertiary) }
                newTrip
                ForEach(list.trips) { t in RoadTripRow(trip: t, currency: list.currency, calendar: calendar) { onOpen(t.tripId) } }
            } else if failed {
                Text("Couldn't load your trips.").themeText(.subline, color: Theme.estimate)
                Button("Try again", action: onRetry).buttonStyle(ThemeSecondaryButtonStyle())
            } else {
                ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(.top, 8 * Theme.unit)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("road-trips")
    }

    @ViewBuilder
    private var newTrip: some View {
        if let onNew { Button("New trip", action: onNew).buttonStyle(ThemeSecondaryButtonStyle()).accessibilityIdentifier("new-road-trip") }
    }
}

/// One road trip as a card that opens its page: in the feed on the day it ended, and in the Road trips list.
struct RoadTripRow: View {
    let trip: RoadTrip
    let currency: String
    let calendar: Calendar
    let onOpen: () -> Void

    var body: some View {
        let cost = WholeTripLogic.listCost(trip, currency: currency)
        Button(action: onOpen) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 4) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        AppIconView(.roadTrip, size: ThemeTokens.typeSubline * 1.2, relativeTo: .subheadline).foregroundStyle(Theme.accent).accessibilityElement().accessibilityLabel("Trip")
                        Text(trip.shownName ?? WholeTripLogic.dates(trip, calendar: calendar)).themeText(.value, color: Theme.textPrimary)
                    }
                    Text(WholeTripLogic.listLine(trip, metric: NowFormat.usesMetric, calendar: calendar)).themeText(.subline)
                    if let estimate = WholeTripLogic.listEstimate(trip, currency: currency) { Text(estimate).themeText(.subline) }
                }
                .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                // The list doesn't say whether a zero is free or priced in another currency: the trip's page does.
                if trip.cost > 0, let text = cost.text {
                    Text(text).themeText(.value, color: Theme.textBody).underline(cost.estimated, pattern: .dot).fixedSize()
                }
                RowChevron()
            }
            .themeCard(padding: 3 * Theme.unit)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("road-trip-\(trip.tripId)")
    }
}

/// The mark of a row that opens something.
struct RowChevron: View {
    var body: some View {
        AppIconView(.forward, size: ThemeTokens.typeCaption * 1.2, relativeTo: .caption).foregroundStyle(Theme.textTertiary)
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
