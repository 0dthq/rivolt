import XCTest

/// The signed-out first screen on a phone: the truck, then the demo, then the way to an account, all without a scroll.
final class FirstScreenUITests: XCTestCase {
    func testTheDemoIsOfferedBeforeTheAccount() {
        let app = XCUIApplication()
        app.launchArguments = ["-rivolt-preview", "signin"]
        app.launch()
        let demo = app.buttons["Try the demo truck"], start = app.buttons["Create account or sign in"]
        XCTAssertTrue(demo.waitForExistence(timeout: 20))
        XCTAssertTrue(start.exists)
        XCTAssertTrue(demo.isHittable && start.isHittable, "both fit on the screen")
        let truck = app.descendants(matching: .any)["now-car-sketch"].firstMatch
        XCTAssertTrue(truck.exists)
        XCTAssertLessThan(truck.frame.maxY, demo.frame.minY)
        XCTAssertLessThan(demo.frame.maxY, start.frame.minY, "look around first, then the account")
    }
}
