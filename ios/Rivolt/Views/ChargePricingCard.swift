import SwiftUI

/// The wording of the pricing summary: what the charge cost and where the price came from, in the ledger's words.
enum ChargePricing {
    struct Summary: Equatable {
        let cost: ChargeCostLine
        let rate: String?
        let source: String
        let network: String?
        /// One sentence on what to do, or nil when the price is a settled one.
        let advice: String?
    }

    static func summary(_ c: ActivityCharge) -> Summary {
        let line = ActivityLogic.costLine(c)
        let network = c.network.flatMap { $0.isEmpty ? nil : $0 }
        let advice: String?
        switch line.tone {
        case .missing: advice = "This charge has no price yet."
        case .estimate: advice = "This is an estimate. Confirm the network or enter the real price."
        case .billed, .free: advice = nil
        }
        return Summary(cost: line, rate: ChargeInsights.costPerKwh(c), source: source(c), network: network, advice: advice)
    }

    /// Where the price came from, as the Money receipts say it.
    static func source(_ c: ActivityCharge) -> String {
        switch c.costSourceEffective ?? "" {
        case "rivian": return "Billed"
        case "home_rate": return c.costSourceDerived == true ? "Home rate (worked out, not recorded)" : "Home rate"
        case "network_estimate": return c.networkState == "confirmed" ? "Your network rate, confirmed" : "Estimate"
        case "observed_estimate": return c.networkState == "confirmed" ? "Typical observed price, confirmed" : "Estimate from typical observed prices"
        case "user": return c.cost == 0 ? "Free · entered by you" : "Entered by you"
        case "home_rate_misapplied": return "Estimate pending · a fast charge was priced at your home rate"
        default: return "Price unknown"
        }
    }
}

/// The charge's price and what to do about it, on the phone: confirm an auto-detected network, change it, or set the price yourself
/// (`ChargePricingEditor`). The same actions as the web's Pricing card; nothing here leaves the app.
struct ChargePricingCard: View {
    let charge: ActivityCharge
    /// Called with the charge as the server now has it priced, so the screen's tiles follow.
    var onPriced: (ActivityCharge) -> Void = { _ in }

    @Environment(AppState.self) private var state
    @State private var model = ChargePricingModel()
    @State private var editing = false

    var body: some View {
        ChargePricingContent(charge: charge, model: model, isDemo: state.isDemo, onEdit: { editing = true }, onConfirm: confirm, onUseForStop: useForStop)
            .task(id: charge.id) {
                model.describe(startedAt: charge.startedAt, vehicleID: charge.vehicleId)
                await model.load(source: state.client, id: charge.id)
            }
            .sheet(isPresented: $editing) {
                ChargePricingEditor(charge: charge, model: model, onChanged: changed)
                    .followsAppearance()
            }
    }

    private func confirm() {
        Task { await model.confirm(source: state.client, id: charge.id, onChanged: changed) }
    }

    private func useForStop() {
        // This charge's own price did not change: only the other screens read again.
        Task { await model.useForStop(source: state.client) { _ in state.chargePricingChanged() } }
    }

    private func changed(_ row: ChargePriceRow?) {
        if let row { onPriced(charge.priced(by: row)) }
        state.chargePricingChanged()
    }
}

/// The card's drawing, apart from its environment so a test can render each state.
struct ChargePricingContent: View {
    let charge: ActivityCharge
    let model: ChargePricingModel
    var isDemo = false
    let onEdit: () -> Void
    let onConfirm: () -> Void
    var onUseForStop: () -> Void = {}

    private var summary: ChargePricing.Summary { ChargePricing.summary(charge) }

    private func tone(_ t: ChargeCostLine.Tone) -> Color {
        switch t {
        case .missing: return Theme.estimate
        case .estimate: return Theme.textBody
        case .free, .billed: return Theme.textPrimary
        }
    }

    var body: some View {
        let s = summary
        ThemeSection(title: "Pricing") {
            VStack(alignment: .leading, spacing: 12) {
                row("Cost", s.cost.text, color: tone(s.cost.tone))
                if let rate = s.rate { row("Price per kWh", rate) }
                row("Source", s.source + (s.network.map { " · \($0)" } ?? ""))
                if let note = rateNote { Text(note).themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true) }
                if let advice = s.advice { Text(advice).themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true) }
                if let r = model.row, let state = r.networkState, !state.isEmpty { networkPanel(r, state: state) }
                status
                if let offer = model.stopOffer, !isDemo { stopPanel(offer) }
                if isDemo {
                    Text("The demo truck's prices can't be changed.").themeText(.subline, color: Theme.textTertiary)
                } else {
                    Button(action: onEdit) { Text("Edit price").frame(maxWidth: .infinity, minHeight: 44) }
                        .buttonStyle(ThemeSecondaryButtonStyle())
                        .accessibilityIdentifier("edit-price")
                        .accessibilityHint("Set the rate or the total you paid for this charge")
                }
            }
            .padding(4 * Theme.unit)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// A session priced from the tracker's typical price, or waiting on the person's own rate: say so.
    private var rateNote: String? {
        guard let r = model.row else { return nil }
        if r.costSourceEffective == "observed_estimate" {
            let word = r.networkState == "confirmed" ? "Typical" : "Estimate: typical"
            return r.estimateMonth.flatMap { $0.isEmpty ? nil : "\(word) price seen in \($0)." } ?? "\(word) price seen for this kind of charger."
        }
        if r.needsRate == true {
            let who = (charge.network ?? "").isEmpty ? "this network" : charge.network ?? ""
            return "Waiting on your rate for \(who). Enter the rate you pay under Charging networks in Settings, or set this charge's price here."
        }
        return nil
    }

    // MARK: The auto-detected network

    @ViewBuilder
    private func networkPanel(_ r: ChargePriceRow, state: String) -> some View {
        let cur = ChargePricingForm.currency(r.currency)
        let unmatched = state == "needs_confirmation" && !(r.pricePerKwh > 0) && !(r.cost > 0)
        if state == "confirmed" {
            Label { Text("Confirmed: \(r.network ?? "network")" + (r.pricePerKwh > 0 ? " · \(NumberText.money(r.pricePerKwh, cur, digits: 3))/kWh" : "")) } icon: { AppIconView(.done, size: 20) }
                .themeText(.subline, color: Theme.textBody)
                .accessibilityIdentifier("network-confirmed")
        } else {
            let strong = state == "needs_confirmation"
            VStack(alignment: .leading, spacing: 6) {
                if unmatched {
                    Text("We couldn't match a network").themeText(.value, color: Theme.estimate)
                    Text("Pick the one you charged at and Rivolt will price this session.").themeText(.subline, color: Theme.textTertiary)
                    if !isDemo {
                        Button(action: onEdit) { Text("Pick a network").frame(maxWidth: .infinity, minHeight: 44) }
                            .buttonStyle(ThemeSecondaryButtonStyle())
                    }
                } else {
                    Text(strong ? "Please confirm · estimated" : "Estimated").themeText(.label, color: strong ? Theme.estimate : Theme.textSecondary)
                    Text("Priced as \(r.network ?? "this network") · \(NumberText.money(r.pricePerKwh, cur, digits: 3))/kWh"
                         + (ChargePricingForm.rateBasisLabel(r.networkEvidence?.rateBasis).map { " (\($0))" } ?? "") + " · from location")
                        .themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                    Text("\(NumberText.money(r.cost, cur)) over \(NumberText.fixed(r.energyAddedKwh, 1)) kWh").themeText(.subline, color: Theme.textBody)
                    if let why = ChargePricingForm.whyLine(r.networkEvidence) { Text(why).themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true) }
                    if let c = r.networkConfidence { Text("Confidence \(Int((c * 100).rounded()))%").themeText(.caption, color: Theme.textTertiary) }
                    if !isDemo {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 8) { confirmButton; changeButton }
                            VStack(spacing: 8) { confirmButton; changeButton }
                        }
                    }
                }
            }
            .padding(3 * Theme.unit)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(strong ? Theme.estimate : Theme.borderStrong, lineWidth: 1))
            .accessibilityIdentifier("network-estimate")
        }
    }

    private var confirmButton: some View {
        Button(action: onConfirm) { Text(model.isSaving ? "Confirming…" : "Confirm").frame(maxWidth: .infinity, minHeight: 44) }
            .buttonStyle(ThemeButtonStyle())
            .disabled(model.isSaving)
            .accessibilityHint("Agree that this is the network you charged at")
    }

    private var changeButton: some View {
        Button(action: onEdit) { Text("Change").frame(maxWidth: .infinity, minHeight: 44) }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .disabled(model.isSaving)
    }

    // MARK: The rest of the stop

    @ViewBuilder
    private func stopPanel(_ o: ChargePricingModel.StopOffer) -> some View {
        if o.step == .done {
            Label { Text("\(o.name) is used for the whole stop.") } icon: { AppIconView(.done, size: 20) }
                .themeText(.subline, color: Theme.textBody)
                .accessibilityIdentifier("stop-network-done")
        } else {
            VStack(alignment: .leading, spacing: 8) {
                Text("This stop has \(o.others.count == 1 ? "another session" : "\(o.others.count) other sessions"). Use \(o.name) for \(o.others.count == 1 ? "it" : "them") too?")
                    .themeText(.value, color: Theme.textPrimary).fixedSize(horizontal: false, vertical: true)
                Button(action: onUseForStop) { Text(o.step == .saving ? "Saving…" : "Use \(o.name)").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(ThemeButtonStyle())
                    .disabled(o.step == .saving)
                Button(action: model.declineStop) { Text("Not now").frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(ThemeSecondaryButtonStyle())
                    .disabled(o.step == .saving)
                if case .failed(let e) = o.step {
                    Label { Text(e.message) } icon: { AppIconView(.warning, size: 18, relativeTo: .subheadline) }.themeText(.subline, color: Theme.estimate)
                }
            }
            .padding(3 * Theme.unit)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
            .accessibilityIdentifier("stop-network")
        }
    }

    // MARK: Status

    @ViewBuilder
    private var status: some View {
        switch model.saveState {
        case .idle, .saving:
            EmptyView()
        case .saved(let readBack):
            Label { Text(readBack ? "Saved. Money and Activity show the new price." : "Saved, but the new price couldn't be read back. Pull to refresh Activity to see it.") } icon: { AppIconView(.done, size: 20) }
                .themeText(.subline, color: Theme.textBody)
                .accessibilityIdentifier("pricing-saved")
        case .failed(let e):
            Label { Text(e.message) } icon: { AppIconView(.warning, size: 18, relativeTo: .subheadline) }.themeText(.subline, color: Theme.estimate)
                .accessibilityIdentifier("pricing-error")
        }
    }

    private func row(_ label: String, _ value: String, color: Color = Theme.textPrimary) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).themeText(.label)
            Text(value).themeText(.value, color: color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityValue(SpokenText.words(value.replacingOccurrences(of: "/kWh", with: " per kilowatt hour")))
    }
}
