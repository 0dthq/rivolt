import XCTest
@testable import Rivolt

final class ChargePricingTests: XCTestCase {
    private let us = Locale(identifier: "en_US")
    private let de = Locale(identifier: "de_DE")

    // MARK: Rate and total

    func testATotalBecomesTheRateThatMakesRateTimesEnergyEqualIt() {
        XCTAssertEqual(ChargePricingForm.rate(fromTotal: 20, energy: 50), 0.4)
        XCTAssertEqual(ChargePricingForm.rate(fromTotal: 31.17, energy: 72.4), 0.43052, "five decimals")
        XCTAssertEqual(ChargePricingForm.rate(fromTotal: 0, energy: 50), 0)
        XCTAssertEqual(ChargePricingForm.rate(fromTotal: 20, energy: 0), 0, "no energy: no rate")
        // Over a realistic session the rounding stays inside a cent.
        for (total, kwh) in [(18.4, 41.3), (7.77, 12.2), (63.2, 98.6), (0.99, 3.1)] {
            let r = ChargePricingForm.rate(fromTotal: total, energy: kwh)
            XCTAssertEqual(r * kwh, total, accuracy: 0.005, "\(total) over \(kwh)")
        }
    }

    func testARateFillsInTheTotalAndBackWithoutDrift() {
        XCTAssertEqual(ChargePricingForm.total(fromRate: 0.5, energy: 50), 25)
        XCTAssertEqual(ChargePricingForm.total(fromRate: 0, energy: 50), 0)
        var d = ChargePricingForm.Draft(currency: "USD")
        d.setTotal("20", energy: 50, locale: us)
        XCTAssertEqual(d.rate, "0.400")
        XCTAssertEqual(d.total, "20")
        d.setRate("0.5", energy: 50, locale: us)
        XCTAssertEqual(d.total, "25.00")
        d.setTotal("", energy: 50, locale: us)
        XCTAssertEqual(d.rate, "", "clearing the total clears the rate")
        d.setRate("0.43", energy: 50, locale: us)
        d.setRate("", energy: 50, locale: us)
        XCTAssertEqual(d.total, "")
    }

    func testARateWorkedOutFromATotalReopensExactlyAndResavesTheSame() throws {
        // 72.4 kWh at 0.43052 comes to 31.17; saved, reopened and saved again, the rate and the cost are the same.
        let reopened = ChargePricingForm.Draft(cost: 31.1699, pricePerKwh: 0.43052, energy: 72.4, currency: "USD", locale: us)
        XCTAssertEqual(reopened.rate, "0.43052")
        XCTAssertEqual(reopened.total, "31.17")
        let p = try ChargePricingForm.savePatch(reopened, energy: 72.4).get()
        XCTAssertEqual(p.pricePerKwh, 0.43052)
        XCTAssertEqual(try XCTUnwrap(p.cost), 0.43052 * 72.4, accuracy: 1e-9)
    }

    func testARowThatOnlyHasATotalStartsFromCostOverEnergy() {
        XCTAssertEqual(ChargePricingForm.seedRate(cost: 20, pricePerKwh: 0, energy: 50), 0.4)
        XCTAssertEqual(ChargePricingForm.seedRate(cost: 20, pricePerKwh: 0.45, energy: 50), 0.45, "the stored rate wins")
        XCTAssertEqual(ChargePricingForm.seedRate(cost: 20, pricePerKwh: 0, energy: 0), 0)
        XCTAssertEqual(ChargePricingForm.seedRate(cost: 0, pricePerKwh: 0, energy: 50), 0)
    }

    func testTheFieldsShowTheKeyboardsDecimalMarkAndParseBack() {
        XCTAssertEqual(ChargePricingForm.rateText(0.4, locale: us), "0.400", "at least three decimals")
        XCTAssertEqual(ChargePricingForm.rateText(0.43052, locale: us), "0.43052")
        XCTAssertEqual(ChargePricingForm.rateText(0.4314, locale: us), "0.4314")
        XCTAssertEqual(ChargePricingForm.rateText(0.4314, locale: de), "0,4314")
        XCTAssertEqual(ChargePricingForm.rateText(0, locale: us), "")
        XCTAssertEqual(ChargePricingForm.totalText(18.4, locale: de), "18,40")
        for t in ["0,4314", "0.4314", " 0.4314 "] { XCTAssertEqual(try? ChargePricingForm.parse(t, decimals: 5).get(), 0.4314) }
    }

    func testWhatIsANumber() {
        func err(_ s: String, _ d: Int = 5) -> ChargePricingForm.FieldError? { if case .failure(let e) = ChargePricingForm.parse(s, decimals: d) { return e }; return nil }
        XCTAssertNil(err("")); XCTAssertNil(err("0")); XCTAssertNil(err("12"))
        XCTAssertEqual(err("0.123456"), .tooManyDecimals)
        XCTAssertEqual(err("18.405", 2), .tooManyDecimals)
        for bad in ["-1", "1e2", "1.2.3", "1,234.5", "abc", ".", "$5"] { XCTAssertEqual(err(bad), .notANumber, bad) }
    }

    func testThePatchesAreWhatTheWebSends() throws {
        let enc = JSON.requestEncoder()
        enc.outputFormatting = [.sortedKeys]
        func body(_ p: ChargePricingPatch) throws -> String { String(decoding: try enc.encode(p), as: UTF8.self) }
        let d = ChargePricingForm.Draft(rate: "0.4", total: "20", currency: "usd")
        XCTAssertEqual(try body(try ChargePricingForm.savePatch(d, energy: 50).get()), #"{"cost":20,"currency":"USD","price_per_kwh":0.4}"#)
        XCTAssertEqual(try body(ChargePricingForm.savePatch(.init(currency: "EUR"), energy: 50).get()), #"{"cost":0,"currency":"EUR","price_per_kwh":0}"#, "blank clears")
        XCTAssertEqual(try body(ChargePricingForm.freePatch(currency: "usd")), #"{"currency":"USD","free":true}"#)
        XCTAssertEqual(try body(ChargePricingForm.clearPatch(currency: nil)), #"{"cost":0,"currency":"USD","price_per_kwh":0}"#)
        XCTAssertEqual(try body(ChargePricingForm.savePatch(.init(rate: "0.4", currency: "USD"), energy: 0).get()), #"{"cost":0,"currency":"USD","price_per_kwh":0.4}"#, "no energy: the rate alone")
        if case .success = ChargePricingForm.savePatch(.init(rate: "x"), energy: 50) { XCTFail("a bad rate is not sent") }
    }

    // MARK: Networks

    private func net(_ name: String, _ price: Double, member: Double? = nil, active: Bool? = nil, slug: String? = nil, currency: String = "USD") -> ChargingNetwork {
        ChargingNetwork(name: name, pricePerKwh: price, currency: currency, memberPricePerKwh: member, memberActive: active, slug: slug)
    }

    func testANetworkIsAppliedBySlugOrByItsRate() throws {
        let enc = JSON.requestEncoder()
        enc.outputFormatting = [.sortedKeys]
        func body(_ p: ChargePricingPatch) throws -> String { String(decoding: try enc.encode(p), as: UTF8.self) }
        let builtIn = net("Example Fast Network", 0.48, member: 0.38, active: true, slug: "example")
        XCTAssertEqual(try body(ChargePricingForm.applyPatch(builtIn, fallbackCurrency: "USD", energy: 50)), #"{"network_slug":"example"}"#, "alone: the server cannot combine it")
        let own = net("My building's charger", 0.31, currency: "CAD")
        XCTAssertEqual(try body(ChargePricingForm.applyPatch(own, fallbackCurrency: "USD", energy: 50)), #"{"cost":15.5,"currency":"CAD","network":"My building's charger","price_per_kwh":0.31}"#, "the cost goes with the rate, or the server leaves the charge unpriced")
    }

    func testTheMemberRateIsOfferedOnlyWhileThePlanIsActive() {
        XCTAssertEqual(ChargePricingForm.effectiveRate(net("A", 0.48, member: 0.38, active: true)), 0.38)
        XCTAssertEqual(ChargePricingForm.effectiveRate(net("A", 0.48, member: 0.38, active: false)), 0.48)
        XCTAssertEqual(ChargePricingForm.effectiveRate(net("A", 0.48, member: nil, active: true)), 0.48)
        XCTAssertEqual(ChargePricingForm.networkLabel(net("A", 0.48, member: 0.38, active: true)), "A - 0.380 USD/kWh member")
        XCTAssertEqual(ChargePricingForm.networkLabel(net("A", 0.48, member: 0.38, active: false)), "A - 0.480 USD/kWh guest")
        XCTAssertEqual(ChargePricingForm.networkLabel(net("A", 0.48)), "A - 0.480 USD/kWh")
        XCTAssertEqual(ChargePricingForm.networkLabel(net("B", 0)), "B - Set your rate in Settings first")
    }

    func testOnlyNetworksWithARateCanBePickedAndTheDetectedOneIsFoundByName() {
        let nets = [net("A", 0.4), net("B", 0), net("C", 0.3)]
        XCTAssertEqual(ChargePricingForm.pickable(nets).map(\.name), ["A", "C"])
        XCTAssertEqual(ChargePricingForm.detected(nets, name: "c")?.name, "C")
        XCTAssertNil(ChargePricingForm.detected(nets, name: nil))
        XCTAssertNil(ChargePricingForm.detected(nets, name: "Z"))
    }

    // MARK: The row and the words

    func testTheEstimateRowDecodesWithItsEvidence() throws {
        let r = try Fixture.decode(ChargePriceRow.self, "charge_one_estimate")
        XCTAssertEqual(r.networkState, "needs_confirmation")
        XCTAssertEqual(r.pricePerKwh, 0.349)
        XCTAssertEqual(r.cost, 28.4)
        XCTAssertEqual(r.network, "Example Fast Network")
        XCTAssertEqual(r.networkConfidence, 0.72)
        XCTAssertEqual(r.costSourceEffective, "network_estimate")
        XCTAssertEqual(r.networkEvidence?.rateBasis, "member")
        XCTAssertEqual(ChargePricingForm.whyLine(r.networkEvidence), "Nearest: Example Fast Network, 120 m; also Another Network, 340 m. The station's own listing names a different network")
        XCTAssertEqual(ChargePricingForm.rateBasisLabel(r.networkEvidence?.rateBasis), "member")
        let billed = try Fixture.decode(ChargePriceRow.self, "charge_one")
        XCTAssertNil(billed.networkState, "a JSON null is no state")
        XCTAssertNil(billed.networkEvidence)
        XCTAssertEqual(billed.costSourceEffective, "rivian")
        XCTAssertEqual(billed.energyAddedKwh, 81.4)
    }

    func testWhyTheNetworkWasChosen() {
        XCTAssertEqual(ChargePricingForm.whyLine(.init(source: "rivian_charger")), "Rivian Adventure Network charger")
        XCTAssertEqual(ChargePricingForm.whyLine(.init(source: "site_memory")), "You confirmed this network at this location before")
        XCTAssertNil(ChargePricingForm.whyLine(.init(source: "none", candidates: [])))
        XCTAssertNil(ChargePricingForm.whyLine(nil))
    }

    func testThePricedChargeCarriesTheServersPrice() throws {
        let row = ChargePriceRow(cost: 20, currency: "USD", pricePerKwh: 0.4, energyAddedKwh: 50, network: nil, costSourceEffective: "user", costSourceDerived: false)
        let c = try Fixture.decode(ActivityResponse.self, "activity").charges[0]
        let p = c.priced(by: row)
        XCTAssertEqual(p.cost, 20)
        XCTAssertEqual(p.costSourceEffective, "user")
        XCTAssertEqual(p.id, c.id)
        XCTAssertEqual(p.energyAddedKwh, c.energyAddedKwh, "the activity's own energy is kept")
        XCTAssertNil(p.network, "the row's network is the truth: none left after the charge was re-priced")
        XCTAssertEqual(ChargePricing.summary(p).source, "Entered by you")
    }
}

/// What the pricing editor sends and how a failure reads.
@MainActor
final class ChargePricingModelTests: XCTestCase {
    final class Fake: ChargePricingSource, @unchecked Sendable {
        var rows: [ChargePriceRow] = []
        var patchError: Error?
        var confirmAnswer: Result<ChargePriceRow, Error> = .failure(APIError.server(status: 409, message: "no estimate"))
        var networks: Result<[ChargingNetwork], Error> = .success([])
        var rowError: Error?
        private(set) var patches: [(String, ChargePricingPatch)] = []
        private(set) var confirms: [String] = []

        func chargePriceRow(id: String) async throws -> ChargePriceRow {
            if let rowError { throw rowError }
            return rows.isEmpty ? ChargePriceRow() : rows.removeFirst()
        }
        func setChargePricing(id: String, patch: ChargePricingPatch) async throws {
            patches.append((id, patch))
            if let patchError { throw patchError }
        }
        func confirmChargePricing(id: String) async throws -> ChargePriceRow { confirms.append(id); return try confirmAnswer.get() }
        func chargingNetworks() async throws -> [ChargingNetwork] { try networks.get() }
        var receipts: [LedgerReceipt] = []
        func monthReceipts(month: String, timeZone: String, vehicleID: String?) async throws -> [LedgerReceipt] { receipts }
    }

    /// A network picked on one session of a two-session stop is offered for the other, and used on a yes.
    func testAPickedNetworkIsOfferedForTheRestOfTheStop() async throws {
        let session = { (id: String) in
            #"{"charge_id":"\#(id)","started_at":"2026-12-01T10:00:00Z","kwh":20,"cost":8,"cost_source":"network_estimate","network_state":"estimated","flags":[]}"#
        }
        let json = """
        {"receipt_id":"rcpt_c1","kind":"dcfc","place":"away","started_at":"2026-12-01T10:00:00Z","local_date":"2026-12-01","spans_days":1,"kwh":40,
        "cost":16,"cost_source":"network_estimate","flags":[],"session_count":2,"unpriced_sessions":0,"sessions":[\(session("c1")),\(session("c2"))]}
        """
        let fake = Fake()
        fake.receipts = [try JSON.decoder().decode(LedgerReceipt.self, from: Data(json.utf8))]
        let m = ChargePricingModel()
        m.describe(startedAt: .now, vehicleID: "v")
        await m.apply(ChargePricingPatch(currency: "USD", pricePerKwh: 0.5, network: "EVgo"), source: fake, id: "c1")
        XCTAssertEqual(m.stopOffer?.others.map(\.chargeId), ["c2"])
        await m.useForStop(source: fake)
        XCTAssertEqual(m.stopOffer?.step, .done)
        XCTAssertEqual(fake.patches.map(\.0), ["c1", "c2"])
        XCTAssertEqual(fake.patches.last?.1.cost, 10)
    }

    func testASaveSendsTheChangeThenReadsTheChargeBack() async {
        let fake = Fake()
        fake.rows = [ChargePriceRow(cost: 20, pricePerKwh: 0.4, energyAddedKwh: 50, costSourceEffective: "user")]
        let m = ChargePricingModel()
        var told: [ChargePriceRow?] = []
        let ok = await m.apply(ChargePricingForm.freePatch(currency: "USD"), source: fake, id: "c1") { told.append($0) }
        XCTAssertTrue(ok)
        XCTAssertEqual(fake.patches.map(\.0), ["c1"])
        XCTAssertEqual(fake.patches.first?.1, ChargePricingPatch(currency: "USD", free: true))
        XCTAssertEqual(m.saveState, .saved(readBack: true))
        XCTAssertEqual(m.row?.pricePerKwh, 0.4, "the server's own row is shown, not what was sent")
        XCTAssertEqual(told.count, 1)
        XCTAssertNotNil(told[0])
    }

    func testASavedChangeIsAnnouncedEvenWhenTheReadBackFails() async {
        let fake = Fake()
        fake.rowError = URLError(.timedOut)
        let m = ChargePricingModel()
        var told = 0
        let ok = await m.apply(ChargePricingPatch(cost: 0, currency: "USD", pricePerKwh: 0), source: fake, id: "c1") { _ in told += 1 }
        XCTAssertTrue(ok)
        XCTAssertEqual(m.saveState, .saved(readBack: false), "the change went through; the price shown may be the old one")
        XCTAssertEqual(told, 1, "Money and Activity are still told to read again")
    }

    func testAFailureIsSaidOnceAndTheScreensAreNotTold() async {
        let cases: [(Error, ChargePricingModel.SaveError)] = [
            (APIError.server(status: 409, message: "charge still in progress"), .inProgress),
            (APIError.server(status: 403, message: "this action is not available from the iPhone app"), .notAllowed),
            (APIError.server(status: 405, message: ""), .notAllowed),
            (APIError.server(status: 404, message: "not found"), .notFound),
            (APIError.server(status: 400, message: "values must be non-negative"), .invalid("values must be non-negative")),
            (APIError.server(status: 403, message: APIError.termsRequiredMessage), .termsRequired),
            (APIError.server(status: 429, message: ""), .tooMany),
            (APIError.server(status: 500, message: ""), .serverError),
            (URLError(.notConnectedToInternet), .offline),
            (URLError(.networkConnectionLost), .offline),
            (URLError(.timedOut), .unknown),
            (APIError.transport(APIError.demoReadOnly), .notAllowed),
        ]
        for (error, want) in cases {
            let fake = Fake()
            fake.patchError = error
            let m = ChargePricingModel()
            var told = 0
            let ok = await m.apply(ChargePricingPatch(cost: 0, currency: "USD", pricePerKwh: 0), source: fake, id: "c1") { _ in told += 1 }
            XCTAssertFalse(ok)
            XCTAssertEqual(m.saveState, .failed(want), "\(error)")
            XCTAssertEqual(told, 0)
            XCTAssertFalse(want.message.contains("web"), "\(want): nothing here sends the person to the web")
        }
    }

    func testConfirmUsesTheServersAnswerAndA409MeansNothingToConfirm() async {
        let fake = Fake()
        let confirmed = ChargePriceRow(cost: 28.4, pricePerKwh: 0.349, energyAddedKwh: 81.4, network: "Example Fast Network", networkState: "confirmed")
        fake.confirmAnswer = .success(confirmed)
        let m = ChargePricingModel()
        var told = 0
        let ok = await m.confirm(source: fake, id: "c1") { _ in told += 1 }
        XCTAssertTrue(ok)
        XCTAssertEqual(fake.confirms, ["c1"])
        XCTAssertEqual(m.row?.networkState, "confirmed")
        XCTAssertEqual(told, 1)

        let none = Fake()
        let m2 = ChargePricingModel()
        let ok2 = await m2.confirm(source: none, id: "c1")
        XCTAssertFalse(ok2)
        XCTAssertEqual(m2.saveState, .failed(.nothingToConfirm))
        XCTAssertEqual(ChargePricingModel.SaveError.nothingToConfirm.message, "This one can't be confirmed as is. Pick the network with Change.")
    }

    func testOneChangeAtATime() async {
        let m = ChargePricingModel(save: .saving)
        let fake = Fake()
        let ok = await m.apply(ChargePricingPatch(cost: 0), source: fake, id: "c1")
        XCTAssertFalse(ok)
        XCTAssertTrue(fake.patches.isEmpty)
    }

    func testLoadReadsTheRowAndThePriceBookAndAMissingBookIsNotAnError() async {
        let fake = Fake()
        fake.rows = [ChargePriceRow(cost: 5, pricePerKwh: 0.1, energyAddedKwh: 50)]
        fake.networks = .failure(URLError(.timedOut))
        let m = ChargePricingModel()
        await m.load(source: fake, id: "c1")
        XCTAssertEqual(m.row?.cost, 5)
        XCTAssertTrue(m.networks.isEmpty)
        XCTAssertFalse(m.rowFailed)
        let bad = Fake()
        bad.rowError = URLError(.notConnectedToInternet)
        let m2 = ChargePricingModel()
        await m2.load(source: bad, id: "c1")
        XCTAssertNil(m2.row)
        XCTAssertTrue(m2.rowFailed)
    }
}
