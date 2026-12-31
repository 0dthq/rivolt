import SwiftUI

/// Sets one charge's price on the phone, with everything the web's Pricing card does: the rate per kWh, the total paid (each fills in the
/// other, the rate staying the one stored number), the currency, Free, Clear, and a network from the person's own list (applied at its
/// rate, or filled into the fields). Sends nothing until a button is pressed; shows what went wrong in words and never leaves the app.
struct ChargePricingEditor: View {
    let charge: ActivityCharge
    let model: ChargePricingModel
    var onChanged: (ChargePriceRow?) -> Void

    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var draft: ChargePricingForm.Draft
    @State private var picked = ""
    /// The form as it opened: Save is for a change.
    @State private var opened: ChargePricingForm.Draft
    @State private var seeded: Bool
    @FocusState private var focus: Field?

    private enum Field { case rate, total }

    init(charge: ActivityCharge, model: ChargePricingModel, onChanged: @escaping (ChargePriceRow?) -> Void) {
        self.charge = charge
        self.model = model
        self.onChanged = onChanged
        let r = model.row
        let energy = r?.energyAddedKwh ?? charge.energyAddedKwh
        let start = ChargePricingForm.Draft(cost: r?.cost ?? charge.cost, pricePerKwh: r?.pricePerKwh ?? 0, energy: energy, currency: r?.currency ?? charge.currency)
        _draft = State(initialValue: start)
        _opened = State(initialValue: start)
        _seeded = State(initialValue: r != nil)
    }

    private var energy: Double { model.row?.energyAddedKwh ?? charge.energyAddedKwh }
    private var rate: Result<Double, ChargePricingForm.FieldError> { ChargePricingForm.parse(draft.rate, decimals: ChargePricingForm.rateDecimals) }
    private var total: Result<Double, ChargePricingForm.FieldError> { ChargePricingForm.parse(draft.total, decimals: ChargePricingForm.totalDecimals) }
    private var rateValue: Double { if case .success(let v) = rate { return v } else { return 0 } }
    private var currencies: [String] { ChargePricingForm.currencies + (ChargePricingForm.currencies.contains(draft.currency) ? [] : [draft.currency]) }
    private var pickable: [ChargingNetwork] { ChargePricingForm.pickable(model.networks) }
    private var chosen: ChargingNetwork? { model.networks.first { $0.name == picked } }
    private var valid: Bool {
        if case .failure = rate { return false }
        if case .failure = total { return false }
        return true
    }
    private var userPriced: Bool { (model.row?.costSourceEffective ?? charge.costSourceEffective) == "user" }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(ChargePricingForm.help).themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                    if !model.networks.isEmpty { networkSection }
                    rateAndTotal
                    currencyMenu
                    Text(ChargePricingForm.previewLine(rate: rateValue, currency: draft.currency, energy: energy))
                        .themeText(.subline, color: Theme.textSecondary)
                        .accessibilityIdentifier("pricing-preview")
                    actions
                    status
                }
                .padding(4 * Theme.unit)
            }
            .themePage()
            .navigationTitle("Edit price")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() }.tint(Theme.accent) }
                // The number pad has no return key. Up here, not in a bar over the keyboard: that bar covered Save price and took its taps.
                if focus != nil {
                    ToolbarItem(placement: .primaryAction) {
                        Button { focus = nil } label: { Label { Text("Hide keyboard") } icon: { AppIconView(.hideKeyboard, size: 20) } }
                            .labelStyle(.iconOnly).tint(Theme.accent)
                            .accessibilityIdentifier("hide-keyboard")
                    }
                }
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .onAppear {
            model.clearStatus()
            if picked.isEmpty, let d = ChargePricingForm.detected(pickable, name: model.row?.network ?? charge.network) { picked = d.name }
        }
        // The charge's own row can arrive after the sheet opened: start from it, unless the person has begun typing.
        .onChange(of: model.row) { _, r in
            guard let r, !seeded else { return }
            seeded = true
            draft = .init(cost: r.cost, pricePerKwh: r.pricePerKwh, energy: r.energyAddedKwh, currency: r.currency ?? charge.currency)
            opened = draft
        }
        .onChange(of: model.saveState) { _, new in
            switch new {
            case .saved:
                AccessibilityNotification.Announcement("Saved").post()
                dismiss()
            case .failed(let e): AccessibilityNotification.Announcement(e.message).post()
            default: break
            }
        }
    }

    // MARK: Fields

    private var rateAndTotal: some View {
        VStack(alignment: .leading, spacing: 12) {
            let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 12)) : AnyLayout(HStackLayout(alignment: .top, spacing: 12))
            layout {
                field("Price per kWh", spoken: "Price per kilowatt hour", placeholder: "0.43", text: Binding(get: { draft.rate }, set: { draft.setRate($0, energy: energy) }),
                      focus: .rate, error: fieldError(rate, .rate), id: "price-per-kwh")
                VStack(alignment: .leading, spacing: 4) {
                    field("Total paid", spoken: "Total paid", placeholder: "18.40", text: Binding(get: { draft.total }, set: { draft.setTotal($0, energy: energy) }),
                          focus: .total, error: fieldError(total, .total), id: "total-paid", enabled: energy > 0)
                }
            }
            if energy > 0 {
                if rateValue > 0, !draft.total.isEmpty {
                    Text(ChargePricingForm.rateLine(rate: rateValue, currency: draft.currency, energy: energy)).themeText(.caption, color: Theme.textTertiary)
                        .accessibilityIdentifier("total-paid-rate")
                }
            } else {
                Text(ChargePricingForm.noEnergy).themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("total-paid-off")
            }
        }
    }

    private func fieldError(_ r: Result<Double, ChargePricingForm.FieldError>, _ f: ChargePricingForm.Field) -> String? {
        if case .failure(let e) = r { return e.message(f) }
        return nil
    }

    private func field(_ label: String, spoken: String, placeholder: String, text: Binding<String>, focus f: Field, error: String?, id: String, enabled: Bool = true) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).themeText(.label)
            TextField(placeholder, text: text)
                .keyboardType(.decimalPad)
                .focused($focus, equals: f)
                .disabled(!enabled)
                .font(Theme.sans(ThemeTokens.typeValue, .regular, relativeTo: .body))
                .foregroundStyle(Theme.textPrimary)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.borderStrong, lineWidth: 1))
                .opacity(enabled ? 1 : 0.5)
                .accessibilityLabel(spoken)
                .accessibilityIdentifier(id)
            if let error { Text(error).themeText(.caption, color: Theme.estimate) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var currencyMenu: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Currency").themeText(.label)
            Picker("Currency", selection: $draft.currency) {
                ForEach(currencies, id: \.self) { Text($0).tag($0) }
            }
            .pickerStyle(.menu)
            .tint(Theme.textPrimary)
            .frame(minHeight: 44)
        }
    }

    // MARK: Networks

    @ViewBuilder private var networkSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Network").themeText(.label)
            if pickable.isEmpty {
                Text("None of your networks has a rate yet. Enter the rate you pay under Charging networks in Settings.").themeText(.caption, color: Theme.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                WrappingMenuPicker(title: "Network", chosen: chosen.map(ChargePricingForm.networkLabel) ?? "Pick a network", selection: $picked) {
                    Text("Pick a network").tag("")
                    ForEach(pickable, id: \.name) { Text(ChargePricingForm.networkLabel($0)).tag($0.name) }
                }
                .accessibilityIdentifier("network-picker")
                if let n = chosen {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { useNetwork(n); fillFields(n) }
                        VStack(spacing: 8) { useNetwork(n); fillFields(n) }
                    }
                    Text("Rivolt remembers the network for this location, so the next charge here is priced right on its own.")
                        .themeText(.caption, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true)
                }
                if pickable.count < model.networks.count {
                    Text("\(ChargePricingForm.setRateFirst) for the others.").themeText(.caption, color: Theme.textTertiary)
                }
            }
        }
    }

    private func useNetwork(_ n: ChargingNetwork) -> some View {
        Button { send(ChargePricingForm.applyPatch(n, fallbackCurrency: draft.currency, energy: energy)) } label: {
            Text("Use this network").frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(ThemeButtonStyle()).disabled(model.isSaving)
        .accessibilityHint("Prices this charge at your rate for \(n.name)")
    }

    private func fillFields(_ n: ChargingNetwork) -> some View {
        Button {
            draft.setRate(ChargePricingForm.rateText(ChargePricingForm.effectiveRate(n)), energy: energy)
            draft.currency = ChargePricingForm.currency(n.currency)
        } label: {
            Text("Fill in the fields").frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(ThemeSecondaryButtonStyle()).disabled(model.isSaving)
    }

    // MARK: Buttons and status

    private var actions: some View {
        VStack(spacing: 8) {
            Button {
                focus = nil
                if case .success(let p) = ChargePricingForm.savePatch(draft, energy: energy) { send(p) }
            } label: {
                Text(model.isSaving ? "Saving…" : "Save price").frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(ThemeButtonStyle())
            .disabled(!valid || draft == opened || model.isSaving)
            .accessibilityIdentifier("save-price")
            Button { send(ChargePricingForm.freePatch(currency: draft.currency)) } label: {
                Text("Mark as free").frame(maxWidth: .infinity, minHeight: 44)
            }
            .buttonStyle(ThemeSecondaryButtonStyle()).disabled(model.isSaving)
            .accessibilityHint("Records this session as free, at zero")
            .accessibilityIdentifier("mark-free")
            if userPriced {
                Button { send(ChargePricingForm.clearPatch(currency: draft.currency)) } label: {
                    Text("Clear my price").frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(ThemeSecondaryButtonStyle()).disabled(model.isSaving)
                .accessibilityHint("Removes the price you entered, so Rivolt's own estimate applies again")
                .accessibilityIdentifier("clear-price")
            }
        }
    }

    @ViewBuilder private var status: some View {
        if case .failed(let e) = model.saveState {
            Label { Text(e.message) } icon: { AppIconView(.warning, size: 20) }.themeText(.value, color: Theme.estimate)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("pricing-error")
        }
    }

    private func send(_ patch: ChargePricingPatch) {
        guard !state.isDemo else { return }
        Task { await model.apply(patch, source: state.client, id: charge.id, onChanged: onChanged) }
    }
}
