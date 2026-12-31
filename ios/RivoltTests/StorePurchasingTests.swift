import StoreKit
import XCTest
@testable import Rivolt

private final class Log: @unchecked Sendable {
    var reported: [String] = []
    var finished: [String] = []
    var tokens: [UUID] = []
    var changes = 0
}

private struct FakeGateway: StoreGateway {
    let log: Log
    var catalog = [StoreProduct(id: "p.month", period: .month), StoreProduct(id: "p.year", period: .year), StoreProduct(id: "p.week", period: .other)]
    var outcome: (StoreProduct) -> StoreOutcome = { _ in .cancelled }
    var restorableSigned: [String] = []
    var restorableAccount: UUID?
    var entitledAccounts: [UUID?] = []
    var purchaseFails: Error?

    func products(ids: [String]) async throws -> [StoreProduct] { catalog.filter { ids.contains($0.id) } }
    func purchase(_ product: StoreProduct, appAccountToken: UUID) async throws -> StoreOutcome {
        log.tokens.append(appAccountToken)
        if let purchaseFails { throw purchaseFails }
        return outcome(product)
    }
    func entitled() async -> [StoreTransaction] {
        entitledAccounts.map { StoreTransaction(signed: "jws-held", account: $0, finish: {}) }
    }
    func restorable() async throws -> [StoreTransaction] {
        restorableSigned.map { s in StoreTransaction(signed: s, account: restorableAccount, finish: { [log] in log.finished.append(s) }) }
    }
}

final class StorePurchasingTests: XCTestCase {
    private let user = UUID(uuidString: "00000000-0000-4000-8000-000000000001")!

    private func make(_ log: Log, gateway: FakeGateway, serverAccepts: Bool = true, refusal: Error? = nil) -> StorePurchasing {
        struct Refused: Error {}
        return StorePurchasing(gateway: gateway, productIDs: ["p.month", "p.year", "p.week"], accountToken: user,
                               report: { [log] s in
                                   if let refusal { throw refusal }
                                   if !serverAccepts { throw Refused() }
                                   log.reported.append(s)
                               },
                               onChange: { [log] in log.changes += 1 })
    }

    private func purchased(_ log: Log) -> (StoreProduct) -> StoreOutcome {
        { p in .purchased(StoreTransaction(signed: "jws-\(p.id)", account: nil, finish: { [log] in log.finished.append("jws-\(p.id)") })) }
    }

    func testTheYearlyAndMonthlyProductsAreToldApartByPeriod() {
        let all = [StoreProduct(id: "a", period: .month), StoreProduct(id: "b", period: .year), StoreProduct(id: "c", period: .other)]
        XCTAssertEqual(StoreLogic.pick(all, yearly: true)?.id, "b")
        XCTAssertEqual(StoreLogic.pick(all, yearly: false)?.id, "a")
        XCTAssertNil(StoreLogic.pick([StoreProduct(id: "c", period: .other)], yearly: true))
    }

    func testTheAccountIdIsTheAppAccountToken() {
        XCTAssertEqual(StoreLogic.accountToken("00000000-0000-4000-8000-000000000001"), user)
        XCTAssertEqual(StoreLogic.accountToken("00000000-0000-4000-8000-00000000ABCD"), UUID(uuidString: "00000000-0000-4000-8000-00000000abcd"))
        XCTAssertNil(StoreLogic.accountToken("not-a-uuid"))
        XCTAssertNil(StoreLogic.accountToken(nil))
    }

    func testAYearlyPurchaseBuysTheYearlyProductWithTheAccountTokenThenReportsThenFinishes() async throws {
        let log = Log()
        var g = FakeGateway(log: log)
        g.outcome = purchased(log)
        try await make(log, gateway: g).purchase(yearly: true)
        XCTAssertEqual(log.tokens, [user])
        XCTAssertEqual(log.reported, ["jws-p.year"])
        XCTAssertEqual(log.finished, ["jws-p.year"])
        XCTAssertEqual(log.changes, 1)
    }

    func testAMonthlyPurchaseBuysTheMonthlyProduct() async throws {
        let log = Log()
        var g = FakeGateway(log: log)
        g.outcome = purchased(log)
        try await make(log, gateway: g).purchase(yearly: false)
        XCTAssertEqual(log.reported, ["jws-p.month"])
    }

    func testATransactionTheServerRefusesIsNotFinishedSoItComesAgain() async {
        let log = Log()
        var g = FakeGateway(log: log)
        g.outcome = purchased(log)
        do {
            try await make(log, gateway: g, serverAccepts: false).purchase(yearly: true)
            XCTFail("a refused transaction must not read as a success")
        } catch {
            XCTAssertEqual(error as? StoreError, .notConfirmed)
        }
        XCTAssertTrue(log.finished.isEmpty)
        XCTAssertEqual(log.changes, 0)
    }

    func testCancelAndPendingAreNotFailures() async {
        let log = Log()
        var g = FakeGateway(log: log)
        for (outcome, expected) in [(StoreOutcome.cancelled, StoreError.cancelled), (.pending, .pending)] {
            g.outcome = { _ in outcome }
            do { try await make(log, gateway: g).purchase(yearly: true); XCTFail("expected \(expected)") } catch { XCTAssertEqual(error as? StoreError, expected) }
        }
        XCTAssertTrue(log.reported.isEmpty)
        XCTAssertNil(ProCopy.purchaseMessage(StoreError.cancelled), "a cancel says nothing")
        XCTAssertEqual(ProCopy.purchaseMessage(StoreError.pending), ProCopy.pending)
    }

    func testNoProductOfThatPeriodIsAMissingProduct() async {
        let log = Log()
        var g = FakeGateway(log: log)
        g.catalog = [StoreProduct(id: "p.week", period: .other)]
        do { try await make(log, gateway: g).purchase(yearly: true); XCTFail("expected productMissing") } catch { XCTAssertEqual(error as? StoreError, .productMissing) }
    }

    func testRestoreReportsEveryEntitlementThenFinishesEach() async throws {
        let log = Log()
        var g = FakeGateway(log: log)
        g.restorableSigned = ["one", "two"]
        try await make(log, gateway: g).restore()
        XCTAssertEqual(log.reported, ["one", "two"])
        XCTAssertEqual(log.finished, ["one", "two"])
    }

    func testRestoreWithNothingSaysSo() async {
        let log = Log()
        do { try await make(log, gateway: FakeGateway(log: log)).restore(); XCTFail("expected nothingToRestore") } catch { XCTAssertEqual(error as? StoreError, .nothingToRestore) }
        XCTAssertEqual(ProCopy.purchaseMessage(StoreError.nothingToRestore), ProCopy.nothingToRestore)
    }

    func testTheServerSendsItsProductsAndEnvironment() throws {
        let d = JSON.decoder()
        let c = try d.decode(AppConfig.self, from: try Fixture.data("app_config"))
        XCTAssertEqual(c.iap?.environment, "Sandbox")
        XCTAssertEqual(c.iap?.products.count, 2)
        XCTAssertTrue(c.purchasesAvailable)
        let none = try d.decode(AppConfig.self, from: Data(#"{"server":"rivolt","api_version":1,"app_login":true}"#.utf8))
        XCTAssertNil(none.iap)
        XCTAssertFalse(none.purchasesAvailable, "no iap, no buy button")
        let empty = try d.decode(AppConfig.self, from: Data(#"{"server":"rivolt","api_version":1,"app_login":true,"iap":{"environment":"Sandbox","products":[]}}"#.utf8))
        XCTAssertFalse(empty.purchasesAvailable)
    }

    func testAPurchaseIsOfferedOnlyWhereTheServerBillsAndHasStoreKit() {
        XCTAssertTrue(StoreLogic.mayOffer(billingEnabled: true, iapAvailable: true))
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: false, iapAvailable: true), "billing off: never sell what everyone has free")
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: nil, iapAvailable: true))
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: true, iapAvailable: false))
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: true, iapAvailable: true, paidViaStripe: true), "Stripe already bills this account: no second subscription")
        XCTAssertTrue(StoreLogic.mayOffer(billingEnabled: true, iapAvailable: true, paidViaStripe: false))
    }

    func testWithBillingOffNoPurchaseOrRestoreUIAppearsAnywhere() {
        // The server sends no iap while billing is off, and the app also checks billing_enabled: neither a Subscribe nor a Restore path exists.
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: false, iapAvailable: true))
        XCTAssertFalse(StoreLogic.mayOffer(billingEnabled: nil, iapAvailable: true))
        let off = try? JSON.decoder().decode(AppConfig.self, from: Data(#"{"server":"rivolt","api_version":1,"app_login":true}"#.utf8))
        XCTAssertEqual(off?.purchasesAvailable, false)
        // Settings lists no purchase row of any kind: the paywall (with its Restore) is reached only through the Rivolt Pro row, which needs plan fields.
        let rows = SettingsLogic.groups(notificationsOffered: false, planOffered: false).flatMap(\.rows)
        XCTAssertFalse(rows.contains(.plan))
        XCTAssertNil(SettingsLogic.Row(rawValue: "restore"), "no stand-alone Restore row exists")
    }

    func testTheTransactionBodyKeepsItsCamelCaseKey() throws {
        let data = try JSONSerialization.data(withJSONObject: ["signedTransaction": "x"])
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(json["signedTransaction"], "x")
        XCTAssertNil(json["signed_transaction"])
    }

    func testAnUnverifiedPurchaseKeepsStoreKitsReasonAndReadsAsNotConfirmed() {
        XCTAssertEqual(try StoreKit2Gateway.verified(VerificationResult<String>.verified("signed")), "signed")
        XCTAssertThrowsError(try StoreKit2Gateway.verified(VerificationResult<String>.unverified("signed", .invalidSignature))) { error in
            XCTAssertEqual(error as? StoreError, .unverified("invalidSignature"))
            XCTAssertEqual(ProCopy.purchaseMessage(error), ProCopy.notConfirmed)
        }
    }

    func testTheMessagesNeverClaimAChargeWasTaken() {
        XCTAssertTrue(ProCopy.unavailable.contains("Nothing was charged"))
        XCTAssertFalse(ProCopy.notConfirmed.contains("Nothing was charged"), "a purchase may have gone through: do not say nothing was charged")
        XCTAssertTrue(ProCopy.notConfirmed.contains("Restore purchases"))
    }

    // MARK: A subscription linked to another account

    private let someoneElse = UUID(uuidString: "00000000-0000-4000-8000-0000000000ff")!

    private func theirs(_ log: Log, account: UUID?) -> StoreTransaction {
        StoreTransaction(signed: "jws-theirs", account: account, finish: { [log] in log.finished.append("jws-theirs") })
    }

    private func thrown(_ work: () async throws -> Void) async -> StoreError? {
        do { try await work(); return nil } catch { return error as? StoreError }
    }

    func testAtLaunchAnotherAccountsTransactionIsNeitherSentNorFinished() async {
        let log = Log()
        let p = make(log, gateway: FakeGateway(log: log))
        let error = await thrown { try await p.confirmUpdate(theirs(log, account: someoneElse)) }
        XCTAssertEqual(error, .otherAccount)
        XCTAssertEqual(log.reported, [])
        XCTAssertEqual(log.finished, [], "kept for its own account")
    }

    func testSubscribeSaysTheSubscriptionIsLinkedToAnotherAccount() async {
        let log = Log()
        var g = FakeGateway(log: log)
        let t = theirs(log, account: someoneElse)
        g.outcome = { _ in .purchased(t) }
        let p = make(log, gateway: g)
        let error = await thrown { try await p.purchase(yearly: true) }
        XCTAssertEqual(error, .otherAccount)
        XCTAssertEqual(log.reported, [])
        XCTAssertEqual(log.finished, [])
        XCTAssertEqual(ProCopy.purchaseMessage(StoreError.otherAccount), "Your Apple ID's Rivolt Pro subscription is linked to another Rivolt account. Sign in to that account to use it, or write to support@rivolt.dev.")
    }

    func testRestoreSaysTheSubscriptionIsLinkedToAnotherAccount() async {
        let log = Log()
        var g = FakeGateway(log: log)
        g.restorableAccount = someoneElse
        g.restorableSigned = ["jws-theirs"]
        let p = make(log, gateway: g)
        let error = await thrown { try await p.restore() }
        XCTAssertEqual(error, .otherAccount)
        XCTAssertEqual(log.reported, [])
        XCTAssertEqual(log.finished, [])
    }

    func testSigningInToTheRightAccountThenTurnsProOn() async throws {
        let log = Log()
        try await make(log, gateway: FakeGateway(log: log)).confirmUpdate(theirs(log, account: user))
        XCTAssertEqual(log.reported, ["jws-theirs"])
        XCTAssertEqual(log.finished, ["jws-theirs"])
        XCTAssertEqual(log.changes, 1, "the plan is read again")
    }

    func testATransactionWithNoTokenStillReachesTheServer() async throws {
        let log = Log()
        try await make(log, gateway: FakeGateway(log: log)).confirmUpdate(theirs(log, account: nil))
        XCTAssertEqual(log.reported, ["jws-theirs"])
    }

    func testASubscriptionTheServerHoldsForAnotherAccountSaysSo() async {
        // This account's own token, and the server still answers 409: the Apple subscription is linked to another account.
        let log = Log()
        let p = make(log, gateway: FakeGateway(log: log), refusal: APIError.server(status: 409, message: "conflict"))
        let error = await thrown { try await p.confirmUpdate(theirs(log, account: user)) }
        XCTAssertEqual(error, .otherAccount)
        XCTAssertEqual(log.finished, [])
    }

    func testARefusedTransactionWithNoTokenIsNotCalledAnotherAccounts() async {
        let log = Log()
        let p = make(log, gateway: FakeGateway(log: log), refusal: APIError.server(status: 400, message: "invalid"))
        let error = await thrown { try await p.confirmUpdate(theirs(log, account: nil)) }
        XCTAssertEqual(error, .notConfirmed)
        XCTAssertEqual(log.finished, [])
    }

    /// What buying says, given how StoreKit ends the purchase and whose subscription this Apple ID already holds.
    private func buying(fails: Error? = nil, held: [UUID?]) async -> (Error?) {
        let log = Log()
        var gateway = FakeGateway(log: log)
        gateway.purchaseFails = fails
        gateway.entitledAccounts = held
        do { try await make(log, gateway: gateway).purchase(yearly: false); return nil } catch { return error }
    }

    func testAFailedPurchaseWithAnotherAccountsSubscriptionSaysSo() async {
        let failed = URLError(.unknown)
        let elsewhere = UUID(uuidString: "00000000-0000-4000-8000-000000000002")!
        let other = await buying(fails: failed, held: [elsewhere])
        XCTAssertEqual(other as? StoreError, .otherAccount)
        let cancelled = await buying(held: [elsewhere])
        XCTAssertEqual(cancelled as? StoreError, .otherAccount)
    }

    func testAFailedPurchaseWithoutOneStaysAsItWas() async {
        let failed = URLError(.unknown)
        for held: [UUID?] in [[], [nil], [user]] {
            let thrown = await buying(fails: failed, held: held)
            XCTAssertEqual(thrown as? URLError, failed)
            let cancelled = await buying(held: held)
            XCTAssertEqual(cancelled as? StoreError, .cancelled)
        }
    }
}
