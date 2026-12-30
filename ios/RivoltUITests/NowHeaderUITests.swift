import XCTest

/// The Now screen's header and title row, with every call answered from fixtures (Rivolt/App/UITestFixtures.swift).
final class NowHeaderUITests: XCTestCase {
    private func launch(_ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let ios = here.deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path, ios.appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += arguments + ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryL"]
        app.launch()
        return app
    }

    /// With the Now redesign the sun/moon switch is on the right, next to the person icon, and nothing in the header or the title row sits on top of anything else.
    func testTheNowV2HeaderAndTitleRowDoNotOverlap() {
        let app = launch(["-uitest-now-v2"])
        let profile = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 20))
        let theme = app.buttons["theme-switch"].firstMatch
        XCTAssertTrue(theme.waitForExistence(timeout: 10), "the sun/moon switch is in the top bar")
        XCTAssertFalse(app.buttons["More"].exists, "no More menu")
        XCTAssertFalse(theme.frame.intersects(profile.frame), "the switch and the person icon are apart")
        XCTAssertLessThanOrEqual(theme.frame.maxX, profile.frame.minX + 1, "the switch is left of the person icon, beside it")
        XCTAssertLessThan(profile.frame.minX - theme.frame.maxX, 12, "next to the person icon, not out by the wordmark")
        let wordmark = app.staticTexts["Rivolt"].firstMatch
        XCTAssertTrue(wordmark.waitForExistence(timeout: 10), "the wordmark is in the top bar")
        XCTAssertFalse(wordmark.frame.intersects(theme.frame), "the wordmark and the switch are apart")
        XCTAssertFalse(wordmark.frame.intersects(profile.frame), "the wordmark and the person icon are apart")
        let picker = app.buttons["Switch vehicle"].firstMatch
        let pill = app.descendants(matching: .any)["now-chip"].firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 10), "the truck picker is there")
        XCTAssertTrue(pill.waitForExistence(timeout: 10), "the state pill is there")
        XCTAssertFalse(picker.frame.intersects(pill.frame), "the truck picker and the state pill do not overlap")
        // The pill's text sits inside its border. At the normal size the pill has 2 pt above and below the text, so only the sides have room to spare.
        let text = pill.staticTexts.firstMatch
        XCTAssertTrue(text.exists)
        XCTAssertTrue(pill.frame.insetBy(dx: 4, dy: 1).contains(text.frame), "the pill's text is inside the pill's border: \(text.frame) in \(pill.frame)")
    }
}
