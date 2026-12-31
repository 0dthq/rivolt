import XCTest

/// With the theme switch (design_preview key theme_switch), the App group of Settings: Auto / Light / Dark as one segmented control (a menu where the text is too large for three segments),
/// driven like a person would with every call answered from fixtures (Rivolt/App/UITestFixtures.swift).
final class AppearanceUITests: XCTestCase {
    private func launch(_ arguments: [String] = []) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let ios = here.deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path, ios.appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += arguments
        app.launch()
        return app
    }

    private func openSettings(_ app: XCUIApplication) -> XCUIElement {
        let button = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), "the person icon is there")
        button.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        let picker = app.descendants(matching: .any)["appearance-picker"].firstMatch
        XCTAssertFalse(picker.exists && picker.isHittable, "Settings opens on the account, not on the appearance control")
        // Stop once it is there: a `for ... where` went on asking for the element through all 24 turns.
        for _ in 0..<24 {
            if picker.exists && picker.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(picker.exists && picker.isHittable, "the appearance control is in the App group")
        return picker
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let screenshot = app.screenshot()  // one capture: a second request is a second chance to time out on a loaded runner
        let a = XCTAttachment(screenshot: screenshot)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        try? FileManager.default.createDirectory(atPath: "/tmp/claude-501/shots", withIntermediateDirectories: true)
        try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/claude-501/shots/\(name).png"))
    }

    func testOneTapFromSettingsSwitchesAutoLightDark() {
        let app = launch(["-uitest-theme-switch"])
        let picker = openSettings(app)
        XCTAssertTrue(picker.buttons["Auto"].exists && picker.buttons["Light"].exists && picker.buttons["Dark"].exists, "three segments")
        picker.buttons["Auto"].tap()  // the simulator keeps the last run's choice
        XCTAssertTrue(picker.buttons["Auto"].isSelected)
        shot(app, "appearance-auto")
        picker.buttons["Light"].tap()
        XCTAssertTrue(picker.buttons["Light"].isSelected)
        shot(app, "appearance-light")
        picker.buttons["Dark"].tap()
        XCTAssertTrue(picker.buttons["Dark"].isSelected)
        shot(app, "appearance-dark")
    }

    func testWithoutTheThemeSwitchAppearanceStaysUnderApp() {
        let app = launch()
        let button = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), "the person icon is there")
        button.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.descendants(matching: .any)["appearance-picker"].firstMatch.exists, "no segmented control")
        let row = app.staticTexts["Appearance"].firstMatch
        for _ in 0..<8 { if row.exists { break }; app.swipeUp() }
        XCTAssertTrue(row.exists, "the App > Appearance row is still there")
    }
}
