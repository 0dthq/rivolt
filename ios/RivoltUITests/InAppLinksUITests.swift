import XCTest

/// No link leaves the app: the site's pages are drawn in it, other sites open in a browser sheet over it, and "See ... in the demo" opens the app's
/// own demo. Every call is answered from fixtures.
final class InAppLinksUITests: XCTestCase {
    private func launch(_ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()"] + arguments
        app.launch()
        return app
    }

    /// A button or a link with these words (a link in a list is a button to the tests).
    private func control(_ words: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@ AND (elementType == %d OR elementType == %d)", words,
                                                             XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.link.rawValue)).firstMatch
    }

    private func words(_ s: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    private func reach(_ e: XCUIElement, in app: XCUIApplication) -> Bool {
        for _ in 0..<12 {
            if e.exists, e.isHittable { return true }
            app.swipeUp(velocity: .slow)
        }
        return false
    }

    func testSupportIsReadInTheAppAndItsLinksStayInIt() {
        let app = launch()
        XCTAssertTrue(app.buttons["settings-button"].firstMatch.waitForExistence(timeout: 20))
        app.buttons["settings-button"].firstMatch.tap()
        let support = control("Support", in: app)
        XCTAssertTrue(reach(support, in: app), "Settings lists Support")
        support.tap()
        XCTAssertTrue(app.navigationBars["Support"].waitForExistence(timeout: 10), "the page opens over Settings")
        XCTAssertTrue(words("Sample support words", in: app).waitForExistence(timeout: 10), "with the server's text")
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = "support-page"; a.lifetime = .keepAlways; add(a)

        app.links["Terms"].firstMatch.tap()
        XCTAssertTrue(app.navigationBars["Terms"].waitForExistence(timeout: 10), "a link to another page goes on in the same sheet")
        XCTAssertTrue(words("October 23, 2026", in: app).exists, "with the earlier versions")
        app.navigationBars["Terms"].buttons.element(boundBy: 0).tap()
        XCTAssertTrue(app.navigationBars["Support"].waitForExistence(timeout: 10))

        app.links["another site"].firstMatch.tap()
        XCTAssertTrue(app.webViews.firstMatch.waitForExistence(timeout: 20) || app.buttons["Close"].firstMatch.exists, "another site opens in a browser sheet")
        XCTAssertEqual(app.state, .runningForeground, "still in the app")
    }

    func testTheDemoButtonOpensTheAppsDemoOnThatTab() {
        let app = launch(["-uitest-planner-gated"])
        XCTAssertTrue(app.buttons["Plan"].firstMatch.waitForExistence(timeout: 20))
        app.buttons["settings-button"].firstMatch.tap()
        let row = app.buttons["Rivolt Pro"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let demo = control("See trends in the demo", in: app)
        XCTAssertTrue(reach(demo, in: app), "the Pro sheet offers the demo")
        demo.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Demo.")).firstMatch.waitForExistence(timeout: 20), "the demo is open")
        XCTAssertFalse(demo.exists, "the sheets are gone")
        XCTAssertEqual(app.state, .runningForeground, "still in the app")
        XCTAssertTrue(app.buttons["Truck"].firstMatch.isSelected, "on the tab that shows it")
    }

    func testANoticesExportLinkOpensTheExportInTheApp() {
        let app = launch(["-uitest-money"])
        let link = control("Export your data", in: app)
        XCTAssertTrue(link.waitForExistence(timeout: 20), "Now shows the notice and its links")
        link.tap()
        XCTAssertTrue(app.buttons["export.start"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground, "still in the app")
    }

    /// The plan screen a link opens (not a button of the screen under it) goes away too when the demo opens.
    func testTheDemoOpensFromThePlanSheetOfALink() {
        let app = launch(["-uitest-planner-gated", "-uitest-money"])
        let link = control("See your plan", in: app)
        XCTAssertTrue(link.waitForExistence(timeout: 20), "Now shows the notice and its link")
        link.tap()
        let demo = control("See trends in the demo", in: app)
        XCTAssertTrue(demo.waitForExistence(timeout: 10), "the plan sheet opened over Now")
        XCTAssertTrue(reach(demo, in: app))
        demo.tap()
        let out = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Demo.")).firstMatch
        XCTAssertTrue(out.waitForExistence(timeout: 20), "the demo is open")
        XCTAssertTrue(demo.waitForNonExistence(timeout: 10), "and the sheet is gone")
        let truck = app.buttons["Truck"].firstMatch
        XCTAssertTrue(truck.isSelected && truck.isHittable, "nothing covers the demo's Truck tab")
    }
}
