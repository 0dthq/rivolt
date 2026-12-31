import UIKit
import XCTest
@testable import Rivolt

private func chicago() -> Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "America/Chicago")!
    c.locale = Locale(identifier: "en_US")
    return c
}

/// The milestone share card: what is on it, what is not, and that it paints.
final class TripMilestoneShareTests: XCTestCase {
    private func milestone() throws -> Milestone {
        try XCTUnwrap(Fixture.decode(MilestonesResponse.self, "milestones").milestones.first)
    }

    private func text(_ c: MoneyShareCard) -> String {
        ([c.eyebrow, c.title, c.subtitle] + c.stats.flatMap { [$0.label, $0.value] } + c.notes).joined(separator: " ")
    }

    func testTheFileNameIsGeneric() throws {
        XCTAssertEqual(MoneyShareCard.fileName(kind: "milestone", date: try milestone().achievedAt, calendar: chicago()), "rivolt-milestone-2026-10.png")
    }

    func testTheMilestoneCardIsTheServersWordsAndTheMonth() throws {
        let m = try milestone()
        let c = MoneyShareCard.milestone(m, calendar: chicago())
        XCTAssertEqual(c.eyebrow, "Milestone · October 2026")
        XCTAssertEqual(c.title, m.title)
        XCTAssertEqual(c.subtitle, m.body)
        XCTAssertEqual(c.stats, [])
    }

    func testAMilestoneNeverCarriesADollarFigure() throws {
        XCTAssertTrue(MoneyShareCard.hasMoney("About $142 at your home rate."))
        XCTAssertTrue(MoneyShareCard.hasMoney("saved 12 USD"))
        XCTAssertFalse(MoneyShareCard.hasMoney("2.85 mi/kWh over 120 mi"))
        let m = Milestone(vehicleId: "v", key: "k", kind: "kwh_1000", achievedAt: try milestone().achievedAt, title: "1,000 kWh charged at home",
                          body: "About $142 at your home rate.")
        let c = MoneyShareCard.milestone(m, calendar: chicago())
        XCTAssertEqual(c.eyebrow, "Milestone · October 2026")
        XCTAssertEqual(c.subtitle, "")
        XCTAssertFalse(text(c).contains("$"))
    }

    @MainActor
    func testTheCardPaintsA1080SquarePNG() throws {
        Theme.registerFonts()
        let png = try XCTUnwrap(MoneyShareCardCanvas.png(MoneyShareCard.milestone(try milestone(), calendar: chicago())))
        XCTAssertEqual(try XCTUnwrap(UIImage(data: png)).size, CGSize(width: 1080, height: 1080))
    }
}
