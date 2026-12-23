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
    func testTheResultIsSaidInTheWebsWords() throws {
        XCTAssertEqual(ChargingNetworksForm.applied(.init(priced: 1, network: "EVgo")), "Priced 1 session at your EVgo rate.")
        XCTAssertEqual(ChargingNetworksForm.applied(.init(priced: 3, network: "EVgo")), "Priced 3 sessions at your EVgo rate.")
        XCTAssertEqual(ChargingNetworksForm.applied(.init(priced: 0, network: "EVgo")), "Nothing to update for EVgo.")
        XCTAssertTrue(ChargingNetworksForm.applyFailed(.unknown).contains("can't say whether they were priced"))
        XCTAssertEqual(ChargingNetworksForm.applyFailed(.serverError), ChargingRatesModel.SaveError.serverError.message)
    }

    func testTheConfirmationShowsTheRateThatWillBeApplied() {
        var n = ChargingNetwork(name: "EVgo", pricePerKwh: 0.59, currency: "USD", memberPricePerKwh: 0.45, memberActive: false, slug: "evgo")
        XCTAssertTrue(ChargingNetworksForm.applyConfirm(n).contains("0.59"), ChargingNetworksForm.applyConfirm(n))
        n.memberActive = true
        XCTAssertTrue(ChargingNetworksForm.applyConfirm(n).contains("0.45"), "the member rate while the membership is on, as the server prices")
        XCTAssertTrue(ChargingNetworksForm.applyConfirm(n).contains("no undo"))
        for (rate, words) in [(0.4825, "0.4825"), (0.48251, "0.48251"), (0.483, "0.483/")] {
            n.memberPricePerKwh = rate
            XCTAssertTrue(ChargingNetworksForm.applyConfirm(n).contains(words), "not rounded: \(ChargingNetworksForm.applyConfirm(n))")
        }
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
