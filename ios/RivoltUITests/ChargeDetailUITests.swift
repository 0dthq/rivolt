import XCTest

/// A charge opened from Activity, driven like a person would with every call answered from fixtures (Rivolt/App/UITestFixtures.swift): the screen says what
/// the charge was (its kind, how long, the battery before and after, the energy, the peak power and what it cost), and the way back to the list works.
final class ChargeDetailUITests: XCTestCase {
    private func launch(_ extra: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments += extra
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        if let size = ProcessInfo.processInfo.environment["UITEST_TEXT_SIZE"] { app.launchArguments += ["-UIPreferredContentSizeCategoryName", size] }
        app.launch()
        return app
    }

    private func label(_ s: String, in app: XCUIApplication) -> XCUIElement {
        app.otherElements.matching(NSPredicate(format: "label == %@", s)).firstMatch
    }

    func testAFastChargeShowsItsFiguresAndGoesBackToTheList() {
        let app = launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Charge,' AND label CONTAINS 'Fast charger'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the fast charge is listed")
        row.tap()
        XCTAssertTrue(app.staticTexts["Fast charge"].firstMatch.waitForExistence(timeout: 20), "the charge opens with its kind as the title")
        XCTAssertTrue(label("Duration, 41 minutes", in: app).waitForExistence(timeout: 10), "how long")
        XCTAssertTrue(label("SoC, 18 percent to 74 percent", in: app).exists, "the battery before and after, in that order")
        XCTAssertTrue(label("Energy, 71.3 kilowatt hours", in: app).exists, "the energy added")
        XCTAssertTrue(label("Max kilowatts, 198.0 kilowatts", in: app).exists, "the peak power")
        XCTAssertTrue(label("Cost, $23.41. billed", in: app).exists, "what it cost, and that it was billed")
        let back = app.buttons["all charges"].firstMatch
        XCTAssertTrue(back.exists)
        back.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 10), "back on the list, the charge is still there")
        XCTAssertFalse(app.staticTexts["Fast charge"].firstMatch.exists, "the detail is gone")
    }

    /// Down to the Pricing card and back up, twice, with slow drags. The page once jumped back down each time the figures came into view, so the top
    /// could not be reached; and the card under the cost tile covered the line that says "billed".
    func testTheTopIsReachedAgainAndTheCostTileIsWhole() {
        let app = launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Charge,' AND label CONTAINS 'Fast charger'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let edit = app.buttons["edit-price"].firstMatch, card = app.staticTexts["Charge"].firstMatch
        let cost = label("Cost, $23.41. billed", in: app), first = label("Duration, 41 minutes", in: app)
        XCTAssertTrue(cost.waitForExistence(timeout: 20))
        func drag(from: CGFloat, to: CGFloat) {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: from))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: to)), withVelocity: .default, thenHoldForDuration: 0.15)
        }
        for round in 1...2 {
            for _ in 0..<12 { if edit.isHittable { break }; drag(from: 0.80, to: 0.35) }
            XCTAssertTrue(edit.isHittable, "round \(round): the Pricing card is on screen")
            for _ in 0..<12 { if first.exists && first.isHittable && first.frame.minY >= 250 { break }; drag(from: 0.35, to: 0.80) }
            XCTAssertTrue(first.exists && first.isHittable, "round \(round): back at the first figures")
            guard first.exists, cost.exists else { return }
            XCTAssertGreaterThanOrEqual(card.frame.minY, cost.frame.maxY, "round \(round): the Charge card starts under the cost tile")
        }
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "cost-tile"; shot.lifetime = .keepAlways; add(shot)
    }

    /// A swipe up that starts on the charge curve scrolls the page, like a swipe anywhere else: the chart's own touch once held the page still.
    func testASwipeThatStartsOnTheCurveScrollsThePage() {
        let app = launch(["-uitest-charge-curve"])
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Charge,' AND label CONTAINS 'Fast charger'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let chart = app.descendants(matching: .any)["Charging curve"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 20), "the curve is drawn")
        for _ in 0..<6 {
            if chart.isHittable { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.8)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.45)))
        }
        XCTAssertTrue(chart.isHittable)
        // Let the page come to rest: a touch on a page that is still coasting is the page's, whatever lies under it.
        Thread.sleep(forTimeInterval: 4)
        let before = chart.frame.minY
        let from = chart.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.7))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -250)), withVelocity: .default, thenHoldForDuration: 0.2)
        print("CHART-DRAG before=\(before) after=\(chart.frame.minY) height=\(chart.frame.height) screen=\(app.frame.height)")
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "after-swipe"; shot.lifetime = .keepAlways; add(shot)
        XCTAssertLessThan(chart.frame.minY, before - 100, "the page moved with the finger")
    }

    /// The price is set on the phone: Edit price opens the editor (no web page), a total typed fills the rate (total over the energy the
    /// page shows), Save sends it and the editor closes with the card saying it saved.
    func testThePriceIsSetOnThePhoneFromATotalPaid() {
        let app = launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Charge,' AND label CONTAINS 'Fast charger'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let edit = app.buttons["edit-price"].firstMatch
        for _ in 0..<24 { if edit.exists && edit.isHittable { break }; app.swipeUp() }
        XCTAssertTrue(edit.waitForExistence(timeout: 10), "the Pricing card has Edit price")
        XCTAssertFalse(app.links["Edit pricing on the web"].exists, "no link to the web")
        edit.tap()
        let total = app.textFields["total-paid"].firstMatch
        XCTAssertTrue(total.waitForExistence(timeout: 10), "the editor has Total paid")
        total.tap()
        // The field holds the charge's own total: clear it, then type.
        total.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 12) + "40")
        let rate = app.textFields["price-per-kwh"].firstMatch
        XCTAssertEqual(rate.value as? String, "0.4914", "40 over the 81.4 kWh the charge row holds")
        // With the number pad still up: nothing lies over Save, so the first tap saves.
        XCTAssertTrue(app.keyboards.firstMatch.exists, "the number pad is up")
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "price-keyboard"; shot.lifetime = .keepAlways; add(shot)
        app.buttons["save-price"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Saved. Money and Activity show the new price."].firstMatch.waitForExistence(timeout: 10), "the card says it saved")
        XCTAssertFalse(app.textFields["total-paid"].firstMatch.exists, "the editor has closed")
    }
}
