import XCTest

/// Money's links stay in the app: a link inside a sentence opens the phone's own settings screen in a sheet, never the browser.
final class MoneyLinksUITests: XCTestCase {
    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        // No opened days, whatever this simulator remembers: Apple's rating sheet can come up on Money and take the tap.
        app.launchArguments += ["-uitest-money", "-rivolt.review.days", "()"]
        app.launch()
        return app
    }

    func testSetHomeRateOpensTheRateScreenInTheAppAndDoneComesBack() {
        let app = launch()
        let tab = app.buttons["Money"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Money tab is there")
        tab.tap()
        let link = app.links["Set home rate"].firstMatch
        for _ in 0..<12 where !link.exists || !link.isHittable { app.swipeUp() }
        XCTAssertTrue(link.waitForExistence(timeout: 10), "the savings card asks for the home rate")
        link.tap()
        XCTAssertTrue(app.navigationBars["Charging rates"].waitForExistence(timeout: 10), "the phone's own rate screen opens")
        XCTAssertEqual(app.state, .runningForeground, "still in the app")
        app.navigationBars["Charging rates"].buttons["Done"].tap()
        XCTAssertTrue(link.waitForExistence(timeout: 10), "back on Money")
        XCTAssertFalse(app.navigationBars["Charging rates"].exists)
    }
}
