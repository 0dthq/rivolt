import XCTest
@testable import Rivolt

/// The lease form: the web's checks and words, in miles or kilometers, and never moving a figure nobody changed.
final class LeaseFormTests: XCTestCase {
    private let zone = TimeZone(identifier: "America/Los_Angeles")!
    private let saved = LeaseTerms(startDate: "2025-06-01", endDate: "2028-06-01", startOdometerMi: 12, allowedMilesTotal: 36000, overagePerMile: 0.25, currency: "USD")

    func testTheServersTermsDecode() throws {
        XCTAssertEqual(try Fixture.decode(LeaseTerms.self, "lease_terms"), saved)
    }

    func testAnEmptyFormSaysWhatEachFieldNeeds() {
        let e = LeaseForm.errors(LeaseForm.Draft(), metric: false, zone: zone)
        XCTAssertEqual(e[.start], "Pick the lease start date")
        XCTAssertEqual(e[.end], "Pick the lease end date")
        XCTAssertEqual(e[.allowed], "Enter the total miles the lease allows, with up to 2 decimals")
        XCTAssertEqual(e[.odometer], "Enter the odometer at the lease start (0 or more), with up to 2 decimals")
        XCTAssertEqual(e[.overage], "Enter the overage rate per mile (0 if none), with up to 4 decimals")
        XCTAssertNil(LeaseForm.terms(LeaseForm.Draft(), saved: nil, metric: false, zone: zone))
    }

    func testTheEndMustBeALaterDay() {
        var d = LeaseForm.draft(saved, metric: false, zone: zone)
        d.end = d.start?.addingTimeInterval(3600) // later, on the same day
        XCTAssertEqual(LeaseForm.errors(d, metric: false, zone: zone)[.end], "The end date must be after the start")
    }

    func testAGroupedOrNegativeOrHugeNumberIsRefusedNotMisread() {
        for bad in ["36,000", "-5", "1e5", "0", "2000001", "abc", " "] {
            var d = LeaseForm.draft(saved, metric: false, zone: zone)
            d.allowed = bad
            XCTAssertNotNil(LeaseForm.errors(d, metric: false, zone: zone)[.allowed], bad)
        }
        var d = LeaseForm.draft(saved, metric: false, zone: zone)
        d.odometer = "0"
        d.overage = "0"
        XCTAssertTrue(LeaseForm.errors(d, metric: false, zone: zone).isEmpty, "zero is an answer for these two")
    }

    func testOpeningAndSavingChangesNothingInEitherUnit() {
        let odd = LeaseTerms(startDate: "2025-06-01", endDate: "2028-06-01", startOdometerMi: 12.34567, allowedMilesTotal: 35999.987, overagePerMile: 0.2512345, currency: "SGD")
        for metric in [false, true] {
            for t in [saved, odd] {
                XCTAssertEqual(LeaseForm.terms(LeaseForm.draft(t, metric: metric, zone: zone), saved: t, metric: metric, zone: zone), t)
            }
        }
        XCTAssertTrue(LeaseForm.currencies("SGD").contains("SGD"), "a currency set on the web stays pickable")
    }

    func testKilometersAreStoredAsMilesAndTheRateThePerMileWay() throws {
        XCTAssertEqual(LeaseForm.draft(saved, metric: true, zone: zone).allowed, "57936.38")
        XCTAssertEqual(LeaseForm.draft(saved, metric: true, zone: zone).overage, "0.1553")
        var d = LeaseForm.draft(saved, metric: true, zone: zone)
        d.allowed = "1609.34"
        d.overage = "0.1"
        let t = try XCTUnwrap(LeaseForm.terms(d, saved: saved, metric: true, zone: zone))
        XCTAssertEqual(t.allowedMilesTotal, 1000, accuracy: 0.01)
        XCTAssertEqual(t.overagePerMile, 0.1609344, accuracy: 1e-9)
        XCTAssertEqual(t.startOdometerMi, 12, "not touched")
    }

    func testADayStaysThatDayInEveryZone() throws {
        for id in ["Pacific/Kiritimati", "Pacific/Pago_Pago", "America/Havana", "Asia/Kolkata"] {
            let z = try XCTUnwrap(TimeZone(identifier: id))
            for day in ["2027-03-14", "2028-02-29", "2027-12-31"] {
                XCTAssertEqual(LeaseForm.day(try XCTUnwrap(LeaseForm.date(day, zone: z)), zone: z), day, id)
            }
        }
    }
}

final class ApplyRateWordsTests: XCTestCase {
    private func preview(typical: Int = 6, unpriced: Int = 0, earlier: Int = 0, earlierPrice: Double = 0) -> RatePreview {
        RatePreview(network: "EVgo", pricePerKwh: 0.52, typical: .init(count: typical, before: 187.2, after: 162.24),
                    unpriced: .init(count: unpriced, before: 0, after: unpriced > 0 ? 20 : 0),
                    earlier: .init(count: earlier, before: earlier > 0 ? 69.12 : 0, after: earlier > 0 ? 74.88 : 0), earlierPrice: earlierPrice, token: "t")
    }

    func testTheQuestionAndItsFiguresAreInTheWebsWords() {
        XCTAssertEqual(ChargingNetworksForm.question(preview()), "6 earlier sessions use a typical price. Use your $0.52 instead?")
        XCTAssertEqual(ChargingNetworksForm.question(preview(typical: 0, unpriced: 1)), "1 earlier session has no price. Use your $0.52?")
        XCTAssertEqual(ChargingNetworksForm.question(preview(typical: 4, unpriced: 2)), "6 earlier sessions have a typical price or none. Use your $0.52 instead?")
        let p = preview(earlier: 3, earlierPrice: 0.48)
        XCTAssertEqual(ChargingNetworksForm.earlierLine(p), "3 sessions use your earlier price of $0.48")
        XCTAssertEqual(ChargingNetworksForm.earlierLine(preview(earlier: 1)), "1 session uses an earlier price of yours")
        XCTAssertEqual(ChargingNetworksForm.totals(p, includeEarlier: false), "Their total: $187.20 now, $162.24 after.")
        XCTAssertEqual(ChargingNetworksForm.totals(p, includeEarlier: true), "Their total: $256.32 now, $237.12 after.")
        XCTAssertEqual(ChargingNetworksForm.offerTitle(p), "Update 6 earlier sessions")
        XCTAssertNil(ChargingNetworksForm.offerTitle(preview(typical: 0)))
        for (rate, words) in [(0.4825, "$0.4825"), (0.48251, "$0.48251"), (0.483, "$0.483")] {
            XCTAssertEqual(ChargingNetworksForm.rateText(rate), words, "not rounded")
        }
    }

    func testTheResultAndUndoAreSaid() {
        XCTAssertEqual(ChargingNetworksForm.updated(1), "1 session updated")
        XCTAssertEqual(ChargingNetworksForm.updated(6), "6 sessions updated")
        XCTAssertEqual(ChargingNetworksForm.putBack(.init(undone: 6, left: 0)), "Put back as they were.")
        XCTAssertEqual(ChargingNetworksForm.putBack(.init(undone: 0, left: 1)), "Nothing was put back. 1 session changed since was left as it is.")
        XCTAssertTrue(ChargingNetworksForm.applyFailed(.unknown).contains("can't say whether they were updated"))
        XCTAssertEqual(ChargingNetworksForm.applyFailed(.serverError), ChargingRatesModel.SaveError.serverError.message)
    }

    func testOnlyAChangedPriceIsAskedAbout() {
        let evgo = ChargingNetwork(name: "EVgo", pricePerKwh: 0.59, currency: "USD", memberPricePerKwh: 0.45, memberActive: false, slug: "evgo")
        var same = evgo
        same.name = "EVgo fast"
        XCTAssertEqual(ChargingNetworksForm.changedRates(from: [evgo], to: [same]), [])
        var member = evgo
        member.memberActive = true
        XCTAssertEqual(ChargingNetworksForm.changedRates(from: [evgo], to: [member]), ["evgo"], "the member rate is now the one paid")
        XCTAssertEqual(ChargingNetworksForm.changedRates(from: [], to: [evgo]), ["evgo"])
        XCTAssertEqual(ChargingNetworksForm.changedRates(from: [evgo], to: [ChargingNetwork(name: "Mine", pricePerKwh: 0.3, currency: "USD")]), [])
    }

    func testAnAccountWithNoEmailIsToldSo() {
        XCTAssertEqual(ChargingRatesModel.saveError(APIError.server(status: 409, message: "no email address on this account")), .invalid("no email address on this account"))
    }
}

private final class FakeCharges: ChargeFinding, @unchecked Sendable {
    var asked: (Date, Date)?
    var answer: Result<ActivityResponse, Error>
    init(_ a: Result<ActivityResponse, Error>) { answer = a }
    func activity(since: Date, until: Date) async throws -> ActivityResponse { asked = (since, until); return try answer.get() }
}

/// A charge opened from Money is found by its id among those that started around the same time.
@MainActor
final class MoneyChargeModelTests: XCTestCase {
    func testItOpensTheChargeWithThatIdOnly() async throws {
        let all = try Fixture.decode(ActivityResponse.self, "activity")
        let c = try XCTUnwrap(all.charges.last)
        let src = FakeCharges(.success(all))
        let m = MoneyChargeModel()
        await m.load(source: src, ref: ChargeRef(id: c.id, startedAt: c.startedAt))
        XCTAssertEqual(m.phase, .loaded(c))
        let asked = try XCTUnwrap(src.asked)
        XCTAssertTrue(asked.0 < c.startedAt && c.startedAt < asked.1)
        await m.load(source: src, ref: ChargeRef(id: "another", startedAt: c.startedAt))
        XCTAssertEqual(m.phase, .gone, "never a neighbour's charge")
    }

    func testAFailedReadCanBeTriedAgain() async {
        let src = FakeCharges(.failure(APIError.transport("down")))
        let m = MoneyChargeModel()
        await m.load(source: src, ref: ChargeRef(id: "c", startedAt: .now))
        guard case .failed = m.phase else { return XCTFail("\(m.phase)") }
        src.answer = .success(ActivityResponse(drives: [], charges: []))
        await m.load(source: src, ref: ChargeRef(id: "c", startedAt: .now))
        XCTAssertEqual(m.phase, .gone)
    }
}
