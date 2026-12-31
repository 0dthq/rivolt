import XCTest
@testable import Rivolt

/// Every shared picture says where the app is.
final class SharedCardAppTests: XCTestCase {
    func testFootersNameTheApp() {
        XCTAssertEqual(MoneyShareCard.footer.first, "Made with Rivolt · rivolt.dev/app") // month and "Your year"
        XCTAssertEqual(TripCardLogic.footer.first, "Recorded with Rivolt · rivolt.dev/app")
        XCTAssertEqual(TripReceiptLogic.footer.first, "Planned with Rivolt · rivolt.dev/app")
    }
}
