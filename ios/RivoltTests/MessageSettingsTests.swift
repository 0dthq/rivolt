import XCTest
@testable import Rivolt

@MainActor
final class MessageSettingsTests: XCTestCase {
    func testTheSettingReadsAsTheServerSendsIt() throws {
        func read(_ s: String) throws -> EngagementSetting { try JSON.decoder().decode(EngagementSetting.self, from: Data(s.utf8)) }
        let all = try read(#"{"weekly_recap":true,"trip_recap":false,"plug_threshold_pct":40,"plug_remind_at":"20:00","timezone":"UTC","timezone_stored":true,"r2_arrival_month":"2027-03"}"#)
        XCTAssertEqual(all, EngagementSetting(weeklyRecap: true, tripRecap: false, r2ArrivalMonth: "2027-03"))
        XCTAssertNil(try read(#"{"weekly_recap":false,"r2_arrival_month":null}"#).tripRecap, "an older server: no trip recap switch")
    }

    func testTheMonthsAreThisOneThroughTwentyFourAheadInUTC() {
        let lastEvening = ISO8601DateFormatter().date(from: "2026-12-31T23:30:00Z")!
        let months = R2MonthLogic.months(now: lastEvening)
        XCTAssertEqual(months.count, 25)
        XCTAssertEqual(months.first, "2026-12")
        XCTAssertEqual(months[1], "2027-01")
        XCTAssertEqual(months.last, "2028-12")
    }

    func testAMonthIsNamedAndTheAnswerSaysWhatWasKept() {
        XCTAssertEqual(R2MonthLogic.name("2027-03"), "March 2027")
        XCTAssertEqual(R2MonthLogic.name("soon"), "soon")
        XCTAssertEqual(R2MonthLogic.saved("2027-03"), "We'll send one email in March 2027.")
        XCTAssertEqual(R2MonthLogic.saved(nil), "Reminder removed.")
    }

    func testThereIsSomethingToDisconnectWhileASignInIsStoredWorkingOrNot() {
        XCTAssertTrue(RivianSignInWords.canDisconnect(RivianStatus(authenticated: true)))
        XCTAssertTrue(RivianSignInWords.canDisconnect(RivianStatus(authenticated: true, needsReauth: true)))
        XCTAssertFalse(RivianSignInWords.canDisconnect(RivianStatus(authenticated: false, needsReauth: true)), "disconnected already, on an older server")
        XCTAssertFalse(RivianSignInWords.canDisconnect(RivianStatus(authenticated: false)))
        XCTAssertFalse(RivianSignInWords.canDisconnect(nil))
    }
}
