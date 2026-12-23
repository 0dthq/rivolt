import XCTest

/// Money's links stay in the app: a link inside a sentence opens the phone's own settings screen in a sheet, never the browser.
final class MoneyLinksUITests: XCTestCase {
    private func launch() -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        // No opened days, whatever this simulator remembers: Apple's rating sheet can come up on Money and take the tap.
        app.launchArguments += ["-uitest-money", "-rivolt.review.days", "()", "-rivolt.offpeakPrompt.dismissed", "NO"]
        app.launch()
        return app
    }

    /// Short drags until the element is well between the pinned title row and the tab bar: a full swipe can stop with it under the title row,
    /// where the tap would go to the title.
    private func scroll(_ app: XCUIApplication, to e: XCUIElement) -> Bool {
        let h = app.frame.height
        for _ in 0..<30 {
            if e.exists, e.frame.minY > h * 0.3, e.frame.maxY < h * 0.8, e.isHittable { return true }
            let up = !e.exists || e.frame.maxY >= h * 0.8
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.6))
            from.press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: up ? 0.4 : 0.75)), withVelocity: .slow, thenHoldForDuration: 0.1)
        }
        return false
    }

    func testAHomeRateSetFromMoneysLinkStaysInTheAppAndTheSavingsFollow() {
        let app = launch()
        let tab = app.buttons["Money"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Money tab is there")
        tab.tap()
        let link = app.links["Set home rate"].firstMatch
        XCTAssertTrue(scroll(app, to: link), "the savings card is on the page")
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

    func testAReceiptsActionOpensTheChargeInTheAppAndGoesBackToMoney() {
        let app = launch()
        let tab = app.buttons["Money"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let add = app.buttons["Add price →"].firstMatch
        XCTAssertTrue(scroll(app, to: add), "a receipt with no price asks for one")
        add.tap()
        let back = app.buttons["charge.back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10), "the charge opens over Money")
        XCTAssertEqual(app.state, .runningForeground, "still in the app")
        XCTAssertTrue(app.staticTexts["Pricing"].firstMatch.waitForExistence(timeout: 10), "with its price")
        back.tap()
        XCTAssertTrue(back.waitForNonExistence(timeout: 10), "back on Money")
    }

    /// Both cards are empty views until their answer is here, so the screen around them has to ask for it.
    func testNowsNoticeAndMoneysOffpeakCardAppear() {
        let app = launch()
        XCTAssertTrue(app.staticTexts["A sample notice"].waitForExistence(timeout: 20), "Now shows the server's notice")
        app.buttons["Money"].firstMatch.tap()
        let set = app.buttons["Set off-peak hours"].firstMatch
        XCTAssertTrue(set.waitForExistence(timeout: 10), "a home rate and no hours: Money asks")
        XCTAssertTrue(scroll(app, to: set))
        set.tap()
        XCTAssertTrue(app.navigationBars["Off-peak schedule"].waitForExistence(timeout: 10), "the phone's own screen opens")
    }

    func testTheLeaseIsChangedInSettings() {
        let app = launch()
        XCTAssertTrue(app.buttons["Money"].firstMatch.waitForExistence(timeout: 20))
        app.buttons["settings-button"].firstMatch.tap()
        let row = app.buttons["Lease"].firstMatch
        XCTAssertTrue(scroll(app, to: row), "Settings lists the lease")
        row.tap()
        let allowed = app.textFields.matching(NSPredicate(format: "label CONTAINS 'allowed over the whole lease'")).firstMatch
        XCTAssertTrue(allowed.waitForExistence(timeout: 10))
        allowed.tap()
        // The simulator may read in kilometers, where the saved figure has two decimals: replace it.
        allowed.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "60000")
        XCTAssertEqual(allowed.value as? String, "60000")
        let save = app.buttons["Save lease"].firstMatch
        XCTAssertTrue(scroll(app, to: save))
        save.tap()
        XCTAssertTrue(app.staticTexts["Saved. See it on Truck."].waitForExistence(timeout: 10), "the server's answer is shown")
    }
}
