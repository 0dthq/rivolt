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

    func testAHomeRateSetFromMoneysLinkStaysInTheAppAndTheSavingsFollow() {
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
        // Closed without a change, the card still asks.
        app.navigationBars["Charging rates"].buttons["Done"].tap()
        XCTAssertTrue(app.navigationBars["Charging rates"].waitForNonExistence(timeout: 10), "back on Money")
        XCTAssertTrue(link.exists)
        // Saved, the card has its figures without pulling to refresh.
        link.tap()
        let field = app.textFields["Price per kilowatt hour"]
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("2")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Saved. '")).firstMatch.waitForExistence(timeout: 10), "the server's answer is shown")
        app.navigationBars["Charging rates"].buttons["Done"].tap()
        XCTAssertTrue(link.waitForNonExistence(timeout: 10), "the savings card no longer asks for the rate")
    }
}
