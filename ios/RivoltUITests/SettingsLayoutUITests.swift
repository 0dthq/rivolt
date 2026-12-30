import XCTest

/// Settings and Units (fixtures answer every call, Rivolt/App/UITestFixtures.swift).
final class SettingsLayoutUITests: XCTestCase {
    private func launch(size: String) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let ios = here.deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path, ios.appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", size]
        // The app is dark until a person picks another look, so a light run says so (TEST_RUNNER_AX_APPEARANCE=light|dark).
        if let look = ProcessInfo.processInfo.environment["AX_APPEARANCE"] { app.launchArguments += ["-rivolt.appearance", look] }
        app.launch()
        let button = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20))
        button.tap()
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        return app
    }

    func testUnitsChoicesAreSegmented() {
        let app = launch(size: "UICTContentSizeCategoryL")
        let units = app.staticTexts["Units"].firstMatch
        var tries = 0
        while !(units.exists && units.isHittable) && tries < 12 { app.swipeUp(); tries += 1 }
        units.tap()
        XCTAssertTrue(app.descendants(matching: .any)["units-distance"].waitForExistence(timeout: 10))
        XCTAssertEqual(app.segmentedControls.count, 2, "two segmented controls at normal sizes")
        shoot(app, "units-default")
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

extension SettingsLayoutUITests {
    /// Default text: the whole Settings list in screenshots (top to bottom), to compare the row layout against main's by eye.
    func testSettingsAtDefaultTextSizeScreenshots() {
        let app = launch(size: "UICTContentSizeCategoryL")
        shoot(app, "settings-default-0")
        for page in 1...6 { app.swipeUp(); shoot(app, "settings-default-\(page)") }
    }
}
