import Foundation

/// The pricing editor's rules, apart from the view so a test can read them. A port of the web's Pricing card
/// (`ChargeDetailPage.tsx` PricingCard) with the same words, and of its "Total paid" field: the rate stays the one stored number,
/// and a total typed in is turned into the rate that makes rate × energy equal it.
enum ChargePricingForm {
    static let currencies = ChargingRatesForm.currencies

    enum FieldError: Error, Equatable {
        case notANumber, tooManyDecimals

        func message(_ field: Field) -> String {
            switch (self, field) {
            case (.notANumber, .rate): return "Enter a rate like 0.43."
            case (.notANumber, .total): return "Enter the total you paid, like 18.40."
            case (.tooManyDecimals, .rate): return "Use at most \(ChargePricingForm.rateDecimals) decimal places."
            case (.tooManyDecimals, .total): return "Use at most 2 decimal places."
            }
        }
    }

    enum Field: Equatable { case rate, total }

    /// A rate keeps five decimals (a rate worked out from a total reopens exactly); a total is money, two.
    static let rateDecimals = 5
    static let totalDecimals = 2

    /// What was typed. Empty is 0 (not set), as on the web. A comma or a point is the decimal mark; digits only, no grouping, no exponent.
    static func parse(_ text: String, decimals: Int) -> Result<Double, FieldError> {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines).replacingOccurrences(of: ",", with: ".")
        if t.isEmpty { return .success(0) }
        guard t.allSatisfy({ ($0 >= "0" && $0 <= "9") || $0 == "." }),
              t.filter({ $0 == "." }).count <= 1, t.contains(where: { $0 >= "0" && $0 <= "9" }) else { return .failure(.notANumber) }
        let after = t.split(separator: ".", omittingEmptySubsequences: false).dropFirst().first?.count ?? 0
        if after > decimals { return .failure(.tooManyDecimals) }
        guard let v = Double(t), v.isFinite else { return .failure(.notANumber) }
        return .success(v)
    }

    /// The rate the charge starts from: the stored rate, or the cost over the energy for a row that only has a total (legacy data, an import).
    static func seedRate(cost: Double, pricePerKwh: Double, energy: Double) -> Double {
        if pricePerKwh > 0 { return pricePerKwh }
        if cost > 0, energy > 0 { return cost / energy }
        return 0
    }

    /// The rate that makes rate × energy the total paid, to five decimals (a cent of drift at most for any real session).
    static func rate(fromTotal total: Double, energy: Double) -> Double {
        guard total > 0, energy > 0 else { return 0 }
        return (total / energy * 1e5).rounded() / 1e5
    }

    /// The total a rate comes to over the energy, in cents.
    static func total(fromRate rate: Double, energy: Double) -> Double {
        guard rate > 0, energy > 0 else { return 0 }
        return (rate * energy * 100).rounded() / 100
    }

    /// A rate as it goes in the field: three to five decimals ("0.43052", "0.400"), nothing for "not set", the keyboard's own decimal mark.
    static func rateText(_ rate: Double, locale: Locale = .current) -> String {
        guard rate > 0 else { return "" }
        var s = String(format: "%.5f", rate)
        for _ in 0..<2 where s.hasSuffix("0") { s.removeLast() }
        return mark(s, locale)
    }

    /// A total as it goes in the field: two decimals, nothing for "not set".
    static func totalText(_ total: Double, locale: Locale = .current) -> String {
        guard total > 0 else { return "" }
        return mark(String(format: "%.2f", total), locale)
    }

    private static func mark(_ s: String, _ locale: Locale) -> String {
        guard let m = locale.decimalSeparator, m != "." else { return s }
        return s.replacingOccurrences(of: ".", with: m)
    }

    /// The two fields and the currency as the form holds them. Each of the two numbers fills in the other as it is typed (the web's behaviour).
    struct Draft: Equatable {
        var rate: String
        var total: String
        var currency: String

        init(rate: String = "", total: String = "", currency: String = "USD") {
            self.rate = rate; self.total = total; self.currency = currency
        }

        /// The form for a charge as it stands: its rate, the total that rate comes to, and its currency (USD when it has none).
        init(cost: Double, pricePerKwh: Double, energy: Double, currency: String?, locale: Locale = .current) {
            let r = ChargePricingForm.seedRate(cost: cost, pricePerKwh: pricePerKwh, energy: energy)
            self.rate = ChargePricingForm.rateText(r, locale: locale)
            self.total = energy > 0 ? ChargePricingForm.totalText(ChargePricingForm.total(fromRate: r, energy: energy), locale: locale) : ""
            self.currency = ChargePricingForm.currency(currency)
        }

        mutating func setRate(_ text: String, energy: Double, locale: Locale = .current) {
            rate = text
            if case .success(let r) = ChargePricingForm.parse(text, decimals: ChargePricingForm.rateDecimals) {
                total = ChargePricingForm.totalText(ChargePricingForm.total(fromRate: r, energy: energy), locale: locale)
            }
        }

        mutating func setTotal(_ text: String, energy: Double, locale: Locale = .current) {
            total = text
            if case .success(let t) = ChargePricingForm.parse(text, decimals: ChargePricingForm.totalDecimals) {
                rate = ChargePricingForm.rateText(ChargePricingForm.rate(fromTotal: t, energy: energy), locale: locale)
            }
        }
    }

    static func currency(_ c: String?) -> String {
        let t = (c ?? "").trimmingCharacters(in: .whitespaces).uppercased()
        return t.count == 3 ? t : "USD"
    }

    /// The patch for Save: the rate typed (or worked out from the total), with the cost it comes to; empty clears the price, as on the web.
    static func savePatch(_ d: Draft, energy: Double) -> Result<ChargePricingPatch, FieldError> {
        switch parse(d.rate, decimals: rateDecimals) {
        case .failure(let e): return .failure(e)
        case .success(let rate):
            let cost = rate > 0 && energy > 0 ? rate * energy : 0
            return .success(ChargePricingPatch(cost: cost, currency: currency(d.currency), pricePerKwh: rate))
        }
    }

    /// "Free": an explicit zero price, which counts as priced.
    static func freePatch(currency c: String?) -> ChargePricingPatch { ChargePricingPatch(currency: currency(c), free: true) }

    /// "Clear the price": a zero cost and rate; the server's own fallbacks (the home rate, a network estimate) take over again.
    static func clearPatch(currency c: String?) -> ChargePricingPatch { ChargePricingPatch(cost: 0, currency: currency(c), pricePerKwh: 0) }

    // MARK: Networks

    /// The rate a network's row prices a session at: the member rate while the person has marked the plan active, else the guest rate.
    static func effectiveRate(_ n: ChargingNetwork) -> Double {
        if n.memberActive == true, (n.memberPricePerKwh ?? 0) > 0 { return n.memberPricePerKwh ?? 0 }
        return n.pricePerKwh
    }

    static let setRateFirst = "Set your rate in Settings first"

    /// "EA - 0.480 USD/kWh member", or the reason a network can't be picked.
    static func networkLabel(_ n: ChargingNetwork) -> String {
        guard ChargingNetworksForm.rateSet(n) else { return "\(n.name) - \(setRateFirst)" }
        let member = n.memberActive == true && (n.memberPricePerKwh ?? 0) > 0
        let suffix = member ? " member" : ((n.memberPricePerKwh ?? 0) > 0 ? " guest" : "")
        return "\(n.name) - \(String(format: "%.3f", effectiveRate(n))) \(ChargePricingForm.currency(n.currency))/kWh\(suffix)"
    }

    /// The networks the person can pick: the ones with a rate of their own, in the list's order.
    static func pickable(_ nets: [ChargingNetwork]) -> [ChargingNetwork] { nets.filter(ChargingNetworksForm.rateSet) }

    /// Applying a network: a built-in one goes by its slug (the server prices at the person's rate and remembers the place); one of the
    /// person's own goes by its rate, currency and name.
    /// A rate alone leaves the cost empty on the server (the charge then stays unpriced in Money), so the cost goes with it, as Save sends.
    static func applyPatch(_ n: ChargingNetwork, fallbackCurrency: String?, energy: Double) -> ChargePricingPatch {
        if let slug = n.slug, !slug.isEmpty { return ChargePricingPatch(networkSlug: slug) }
        let rate = effectiveRate(n)
        return ChargePricingPatch(cost: rate > 0 && energy > 0 ? rate * energy : 0, currency: n.currency.isEmpty ? currency(fallbackCurrency) : currency(n.currency), pricePerKwh: rate, network: n.name)
    }

    /// The network the detection named, found in the person's list (names compared without case).
    static func detected(_ nets: [ChargingNetwork], name: String?) -> ChargingNetwork? {
        guard let want = name?.lowercased(), !want.isEmpty else { return nil }
        return nets.first { $0.name.lowercased() == want }
    }

    // MARK: Words

    static let help = "Set the price for this charge. Enter either the rate per kWh or the total you paid: each fills in the other (total = rate × energy). Leave both blank to clear your price (this also undoes Free)."
    static let noEnergy = "Needs the energy added, which this charge doesn't have. Enter a rate instead."

    /// "= $0.400/kWh over 50.0 kWh", under Total paid.
    static func rateLine(rate: Double, currency: String, energy: Double) -> String {
        "= \(NumberText.money(rate, currency, digits: 3))/kWh over \(NumberText.fixed(energy, 1)) kWh"
    }

    /// "≈ $20.00 over 50.0 kWh", the preview next to the buttons.
    static func previewLine(rate: Double, currency: String, energy: Double) -> String {
        rate > 0 && energy > 0
            ? "≈ \(NumberText.money(rate * energy, currency)) over \(NumberText.fixed(energy, 1)) kWh"
            : "Energy: \(NumberText.fixed(energy, 1)) kWh"
    }

    /// "Nearest: Name, 120 m; also …" from the detection's evidence, as the web's `whyLine`.
    static func whyLine(_ ev: ChargePriceRow.NetworkEvidence?) -> String? {
        guard let ev else { return nil }
        if ev.source == "rivian_charger" { return "Rivian Adventure Network charger" }
        if ev.source == "site_memory" { return "You confirmed this network at this location before" }
        guard let c = ev.candidates, let first = c.first else { return nil }
        var s = "Nearest: \(first.network), \(metres(first.distM))"
        if c.count > 1 { s += "; also " + c.dropFirst().map { "\($0.network), \(metres($0.distM))" }.joined(separator: ", ") }
        if ev.nodeCheck?.agree == false { s += ". The station's own listing names a different network" }
        return s
    }

    private static func metres(_ m: Double) -> String { m >= 1000 ? "\(NumberText.fixed(m / 1000, 1)) km" : "\(Int(m.rounded())) m" }

    static func rateBasisLabel(_ b: String?) -> String? {
        switch b {
        case "member": return "member"
        case "guest": return "guest"
        case "override": return "your price"
        default: return nil
        }
    }
}
