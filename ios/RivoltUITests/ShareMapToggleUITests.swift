import XCTest

/// One drive's share sheet (the receipt, answered from fixtures): the map is a switch, off under Private, and the choice is still there the next
/// time the sheet opens, as on the website.
final class ShareMapToggleUITests: XCTestCase {
    func testTheRouteMapChoiceIsKeptForTheNextOpen() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-share-map"]
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Drive,'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "a drive is listed")
        row.tap()

        let share = app.buttons["Share this drive"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 20), "the drive has a Share button")
        share.tap()
        let map = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Route map")).firstMatch
        XCTAssertTrue(map.waitForExistence(timeout: 20), "the map switch is offered once the route is in")
        // The choice is kept on the simulator between runs: start from Private.
        app.buttons["Private"].firstMatch.tap()
        XCTAssertTrue(mapSwitch(app, value: "0").waitForExistence(timeout: 20), "off under Private; switches now: \(switches(app))")
        map.tap()
        XCTAssertTrue(mapSwitch(app, value: "1").waitForExistence(timeout: 20), "turned on; switches now: \(switches(app))")
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(map.waitForNonExistence(timeout: 20), "the sheet is dismissed")

        XCTAssertTrue(share.waitForExistence(timeout: 10), "back on the drive")
        share.tap()
        // A tap while the page is still settling after the dismissal can present nothing: one more tap if the sheet is not up.
        if !map.waitForExistence(timeout: 8) { share.tap() }
        XCTAssertTrue(mapSwitch(app, value: "1").waitForExistence(timeout: 20), "still on; switches now: \(switches(app))")
        app.buttons["Private"].firstMatch.tap()
    }

    private func mapSwitch(_ app: XCUIApplication, value: String) -> XCUIElement {
        app.switches.matching(NSPredicate(format: "label BEGINSWITH %@ AND value == %@", "Route map", value)).firstMatch
    }

    /// For a failure message: every switch on screen with its value.
    private func switches(_ app: XCUIApplication) -> String {
        app.switches.allElementsBoundByIndex.map { "\($0.label.prefix(30)) = \($0.value as? String ?? "?")" }.joined(separator: "; ")
    }
}
