import XCTest
@testable import Rivolt

/// Every shared picture says where the app is, and the share sends the marked App Store link beside it.
final class SharedCardAppTests: XCTestCase {
    func testFootersNameTheApp() {
        XCTAssertEqual(MoneyShareCard.footer.first, "Made with Rivolt · rivolt.dev/app") // month and "Your year"
        XCTAssertEqual(TripCardLogic.footer.first, "Recorded with Rivolt · rivolt.dev/app")
        XCTAssertEqual(TripReceiptLogic.footer.first, "Planned with Rivolt · rivolt.dev/app")
    }

    func testTheLinkIsTheMarkedAppStoreLink() {
        XCTAssertEqual(SharedCard.appLink, "https://apps.apple.com/app/apple-store/id6825161352?pt=129653414&ct=share&mt=8")
    }
}
