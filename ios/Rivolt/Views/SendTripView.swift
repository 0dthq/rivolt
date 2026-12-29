import SwiftUI

/// "Send to truck" for the one-day plan on screen; each day of a longer trip has its own (`MultidaySections`). Why neither can go is said here once.
struct SendTripSection: View {
    let model: TripPlanModel

    var body: some View {
        if let trip = model.tripToSend() { ThemeSection(title: "Your truck") { SendTripButton(model: model, trip: trip).id(trip) } } else if let why = model.cantSend {
            ThemeSection(title: "Your truck") { Text(why).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true) }
        }
    }
}

/// Sends a trip to the truck's navigation: once per press of Send, after a look at what goes. Nothing unless the account has the feature and is an
/// owner or a driver of the truck.
struct SendTripButton: View {
    @Environment(AppState.self) private var state
    let model: TripPlanModel
    let trip: TripToSend
    @State private var withCharging = true

    private var sending: SendTripModel { model.sending }

    var body: some View {
        VStack(alignment: .leading, spacing: 2 * Theme.unit) {
            switch sending.phase(trip) {
            case .asking: confirm
            case .ready: button("Send to truck")
            case .sending: button("Sending…").disabled(true)
            case .ended(let outcome):
                button("Send to truck")
                let said = SendTripLogic.words(outcome)
                Text(said.text).themeText(.subline, color: said.tone == .ok ? Theme.textBody : Theme.estimate).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("send-to-truck-answer")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onChange(of: sending.phase(trip)) { _, new in
            if case .ended(let o) = new { AccessibilityNotification.Announcement(SendTripLogic.words(o).text).post() }
        }
    }

    private func button(_ title: String) -> some View {
        Button(title) { sending.ask(trip) }.buttonStyle(ThemeSecondaryButtonStyle()).disabled(model.busy)
    }

    @ViewBuilder
    private var confirm: some View {
        let going = SendTripLogic.going(trip, withCharging: withCharging), planned = trip.stops.contains(where: \.planned)
        let tooMany = going.count > SendTripLogic.maxStops
        Text("Send this trip to \(model.truckName)?").themeText(.title, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
        if sending.earlierWasUnclear { Text(SendTripLogic.earlierUnclear).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true) }
        row("From", trip.stops.first?.name ?? "")
        row("Stops", SendTripLogic.between(going))
        row("To", trip.stops.last?.name ?? "")
        if planned {
            Toggle(isOn: $withCharging) { Text("Include Rivolt's charging stops").themeText(.value, color: Theme.textPrimary) }
                .tint(Theme.accent).frame(minHeight: 44)
        }
        Text(SendTripLogic.note(planned: planned, withCharging: withCharging)).themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
        if tooMany { Text(SendTripLogic.tooMany).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true) }
        Button { Task { await sending.send(trip, withCharging: withCharging, source: state.client) } } label: { Text("Send").frame(maxWidth: .infinity) }
            .buttonStyle(ThemeButtonStyle()).disabled(tooMany || model.busy)
        Button("Cancel") { sending.cancel(trip) }.buttonStyle(ThemeSecondaryButtonStyle())
    }

    private func row(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(label).themeText(.label)
            Text(value).themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}
