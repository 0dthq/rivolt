import XCTest

/// The largest accessibility text size (AX3 and up) on a small phone's screens, with every call answered from fixtures (Rivolt/App/UITestFixtures.swift):
/// the header's two buttons stay apart and the planner form's FROM and TO labels keep a readable line.
final class LargestTextUITests: XCTestCase {
    private func launch(_ arguments: [String] = [], size: String = "UICTContentSizeCategoryAccessibilityXXXL") -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let ios = here.deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path, ios.appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += arguments + ["-UIPreferredContentSizeCategoryName", size]
        app.launch()
        return app
    }

    func testTheNowHeaderHasNoMoreMenuAndPullToRefreshStays() {
        let app = launch()
        let profile = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(profile.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["More"].exists, "the refresh menu is gone: refreshing is a pull on the screen")
        // The screen's scroll view still takes the pull (it is .refreshable) and the bar is untouched after it.
        let scroll = app.scrollViews.firstMatch
        XCTAssertTrue(scroll.waitForExistence(timeout: 10))
        scroll.swipeDown()
        XCTAssertTrue(profile.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["More"].exists)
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
        // The pill's text sits inside the pill with room to spare, even when it wraps to two lines.
        let text = pill.staticTexts.firstMatch
        XCTAssertTrue(text.exists)
        XCTAssertTrue(pill.frame.insetBy(dx: 4, dy: 4).contains(text.frame), "the pill's text is inside the pill's border: \(text.frame) in \(pill.frame)")
    }

    func testThePlanFormLabelsAreNotBrokenOneLetterPerLine() {
        let app = launch()
        let plan = app.buttons["Plan"].firstMatch
        XCTAssertTrue(plan.waitForExistence(timeout: 20))
        plan.tap()
        let from = app.staticTexts["From"].firstMatch
        XCTAssertTrue(from.waitForExistence(timeout: 20))
        XCTAssertLessThan(from.frame.height, from.frame.width * 1.5, "FROM reads as a word, not a column of letters")
    }

    /// AX3 on a small phone: the drive detail's title ("Round trip") is never broken inside a word. It keeps one line of its own with Share and the
    /// back link under it, instead of being squeezed beside them.
    func testTheDriveDetailTitleStaysWholeAtAX3() {
        let app = launch(["-uitest-round-trip"], size: "UICTContentSizeCategoryAccessibilityXL")
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Drive,' AND label CONTAINS 'Round trip'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let title = app.staticTexts["Round trip"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 20), "it opens as a round trip")
        let share = app.buttons["Share this trip"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(title.frame.width, title.frame.height * 3, "the title is one line, not 'Roun' over 'd trip': \(title.frame)")
        XCTAssertLessThanOrEqual(title.frame.maxY, share.frame.minY + 1, "Share sits under the title, not beside it")
        let back = app.buttons["all drives"].firstMatch
        XCTAssertTrue(back.exists)
        XCTAssertFalse(share.frame.intersects(back.frame), "Share and the back link are apart")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "ax3-detail-header"
        shot.lifetime = .keepAlways
        add(shot)
    }

    // MARK: The settings screens at AX3 (the size the release check uses) on a small phone

    private func openSettings(_ row: String, _ arguments: [String] = [], size: String = "UICTContentSizeCategoryAccessibilityXL") -> XCUIApplication {
        let app = launch(arguments, size: size)
        let button = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20))
        button.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        let r = app.buttons[row].firstMatch
        XCTAssertTrue(reach(r, app), "\(row) is in the list")
        r.tap()
        return app
    }

    private func reach(_ e: XCUIElement, _ app: XCUIApplication) -> Bool {
        var tries = 0
        while !(e.exists && e.isHittable) && tries < 15 { app.swipeUp(velocity: .slow); tries += 1 }
        return e.exists && e.isHittable
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// The file choice is longer than a line at this size: it wraps in the closed menu, which once cut it at top and bottom.
    func testTheExportFileChoiceIsWholeAtAX3() {
        let app = openSettings("Export your data")
        let file = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'File'")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        // The cut menu was 62 points high around 94 points of text.
        XCTAssertGreaterThanOrEqual(file.frame.height, 80, "the menu grew with its two lines: \(file.frame)")
        XCTAssertEqual(file.value as? String, "Spreadsheets (CSV, in a zip)", "VoiceOver reads the title, then the choice")
        keep(app, "ax3-export")
        file.tap()
        app.buttons["One JSON file"].firstMatch.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == 'File' AND value == 'One JSON file'")).firstMatch.waitForExistence(timeout: 5), "the choice still changes")
        file.tap()
        app.buttons["Spreadsheets (CSV, in a zip)"].firstMatch.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == 'File' AND value BEGINSWITH 'Spreadsheets'")).firstMatch.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(file.frame.height, 80, "and grows again for the longer one: \(file.frame)")
        keep(app, "ax3-export-picked-again")
    }

    /// A network's rates each have a row of their own, wide enough for the figure, and the two buttons under the list are not side by side.
    func testTheNetworkRatesHaveRoomAtAX3() {
        let app = openSettings("Charging networks", ["-uitest-money"])
        let guest = app.textFields["Guest rate per kilowatt hour"].firstMatch
        XCTAssertTrue(guest.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(guest.frame.width, 120, "the rate is readable: \(guest.frame)")
        keep(app, "ax3-networks")
        let add = app.buttons["+ Add network"].firstMatch, reset = app.buttons["Reset to defaults"].firstMatch
        XCTAssertTrue(reach(reset, app))
        XCTAssertLessThanOrEqual(add.frame.maxY, reset.frame.minY, "one under the other")
        keep(app, "ax3-networks-buttons")
    }

    // MARK: The same screens at the largest size of all (AX5), where nothing may be cut

    private let largest = "UICTContentSizeCategoryAccessibilityXXXL"

    /// "All-Purpose" and "Yes, I have it" take two lines at this size: the closed menus once showed the middle of them only.
    func testThePlannerMenusAreWholeAtTheLargestSize() {
        let app = openSettings("Trip planner", ["-uitest-money"], size: largest)
        let mode = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Default drive mode'")).firstMatch
        XCTAssertTrue(reach(mode, app))
        keep(app, "ax5-planner-mode")
        if app.frame.width < 380 { XCTAssertGreaterThanOrEqual(mode.frame.height, 90, "the menu grew with its words: \(mode.frame)") }  // one line is enough on a wider phone
        XCTAssertEqual(mode.value as? String, "All-Purpose")
    }

    func testTheOffpeakDaysAreWholeAtTheLargestSize() {
        let app = openSettings("Off-peak schedule", ["-uitest-money"], size: largest)
        let add = app.buttons["Add a window"].firstMatch
        XCTAssertTrue(reach(add, app))
        add.tap()
        let days = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Days'")).firstMatch
        XCTAssertTrue(days.waitForExistence(timeout: 10))
        XCTAssertTrue(reach(days, app))
        keep(app, "ax5-offpeak-days")
        if app.frame.width < 380 { XCTAssertGreaterThanOrEqual(days.frame.height, 90, "the menu grew with its words: \(days.frame)") }  // one line is enough on a wider phone
        XCTAssertEqual(days.value as? String, "Every day")
    }

    /// A device's name has the row to itself, so it breaks between words and not inside them.
    func testADeviceNameHasTheRowToItselfAtTheLargestSize() {
        let app = openSettings("Signed-in devices", size: largest)
        let name = app.staticTexts["Example browser"].firstMatch, signOut = app.buttons["Sign out Example browser"].firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 10))
        keep(app, "ax5-devices")
        XCTAssertTrue(reach(signOut, app))
        XCTAssertLessThanOrEqual(name.frame.maxY, signOut.frame.minY, "the button is under the name: \(name.frame), \(signOut.frame)")
        let mine = app.staticTexts["Example iPhone"].firstMatch, pill = app.staticTexts["THIS IPHONE"].firstMatch
        XCTAssertTrue(mine.exists && pill.exists)
        XCTAssertLessThanOrEqual(mine.frame.maxY, pill.frame.minY, "the tag is under the name")
    }
}
