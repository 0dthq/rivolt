import Foundation

/// What the pricing editor needs of one charge, from `GET /api/charges/{id}` (and the answer of `POST .../pricing/confirm`):
/// the stored price, the ledger's classification of it and the auto-detected network's verify record. The other fields of the row
/// are not decoded. Held in memory while the charge's screen is open, never stored.
struct ChargePriceRow: Decodable, Equatable {
    let cost: Double
    let currency: String?
    let pricePerKwh: Double
    let energyAddedKwh: Double
    let network: String?
    let costSourceEffective: String?
    let costSourceDerived: Bool?
    let estimatedCost: Double?
    let estimatedCurrency: String?
    /// "estimated", "needs_confirmation" or "confirmed" for a fast charge whose network Rivolt worked out; nil otherwise.
    let networkState: String?
    let networkConfidence: Double?
    let networkEvidence: NetworkEvidence?
    let needsRate: Bool?
    let rateSlug: String?
    let estimateMonth: String?
    let estimateUrl: String?

    // The row's own fields are Go field names; the ledger's and the verify record's are snake case, which the decoder turns into camel case.
    private enum CodingKeys: String, CodingKey {
        case cost = "Cost", currency = "Currency", pricePerKwh = "PricePerKWh", energyAddedKwh = "EnergyAddedKWh", network = "Network"
        case costSourceEffective, costSourceDerived, estimatedCost, estimatedCurrency
        case networkState, networkConfidence, networkEvidence, needsRate, rateSlug, estimateMonth, estimateUrl
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cost = try c.decodeIfPresent(Double.self, forKey: .cost) ?? 0
        currency = try c.decodeIfPresent(String.self, forKey: .currency)
        pricePerKwh = try c.decodeIfPresent(Double.self, forKey: .pricePerKwh) ?? 0
        energyAddedKwh = try c.decodeIfPresent(Double.self, forKey: .energyAddedKwh) ?? 0
        network = try c.decodeIfPresent(String.self, forKey: .network)
        costSourceEffective = try c.decodeIfPresent(String.self, forKey: .costSourceEffective)
        costSourceDerived = try c.decodeIfPresent(Bool.self, forKey: .costSourceDerived)
        estimatedCost = try c.decodeIfPresent(Double.self, forKey: .estimatedCost)
        estimatedCurrency = try c.decodeIfPresent(String.self, forKey: .estimatedCurrency)
        networkState = try c.decodeIfPresent(String.self, forKey: .networkState)
        networkConfidence = try c.decodeIfPresent(Double.self, forKey: .networkConfidence)
        networkEvidence = try? c.decodeIfPresent(NetworkEvidence.self, forKey: .networkEvidence)
        needsRate = try c.decodeIfPresent(Bool.self, forKey: .needsRate)
        rateSlug = try c.decodeIfPresent(String.self, forKey: .rateSlug)
        estimateMonth = try c.decodeIfPresent(String.self, forKey: .estimateMonth)
        estimateUrl = try c.decodeIfPresent(String.self, forKey: .estimateUrl)
    }

    init(cost: Double = 0, currency: String? = "USD", pricePerKwh: Double = 0, energyAddedKwh: Double = 0, network: String? = nil,
         costSourceEffective: String? = nil, costSourceDerived: Bool? = nil, estimatedCost: Double? = nil, estimatedCurrency: String? = nil,
         networkState: String? = nil, networkConfidence: Double? = nil, networkEvidence: NetworkEvidence? = nil,
         needsRate: Bool? = nil, rateSlug: String? = nil, estimateMonth: String? = nil, estimateUrl: String? = nil) {
        self.cost = cost; self.currency = currency; self.pricePerKwh = pricePerKwh; self.energyAddedKwh = energyAddedKwh; self.network = network
        self.costSourceEffective = costSourceEffective; self.costSourceDerived = costSourceDerived
        self.estimatedCost = estimatedCost; self.estimatedCurrency = estimatedCurrency
        self.networkState = networkState; self.networkConfidence = networkConfidence; self.networkEvidence = networkEvidence
        self.needsRate = needsRate; self.rateSlug = rateSlug; self.estimateMonth = estimateMonth; self.estimateUrl = estimateUrl
    }

    /// What the detection saw: where the network came from and what rate basis priced it.
    struct NetworkEvidence: Decodable, Equatable {
        var source: String?
        var candidates: [Candidate]?
        var nodeCheck: NodeCheck?
        var rateBasis: String?

        struct Candidate: Decodable, Equatable {
            var network: String
            var slug: String?
            var distM: Double
        }

        struct NodeCheck: Decodable, Equatable {
            var agree: Bool?
        }
    }
}

/// The body of `PATCH /api/charges/{id}/pricing`. Only the fields set are sent. A zero cost and rate clear the price; `free` records an
/// explicit zero price; `networkSlug` prices the charge at the person's own rate for that network (and can't be combined with the others).
struct ChargePricingPatch: Encodable, Equatable {
    var cost: Double?
    var currency: String?
    var pricePerKwh: Double?
    var free: Bool?
    var networkSlug: String?
    var network: String?
}
