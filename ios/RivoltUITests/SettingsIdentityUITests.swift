import XCTest

/// Settings opens from the account's circle (its initial, as on the web) and starts with who is signed in and how the Rivian connection is
/// doing; the groups under it are the web's, in the web's order. Every call is answered from fixtures (Rivolt/App/UITestFixtures.swift).
final class SettingsIdentityUITests: XCTestCase {
    private func launch(_ mode: String) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        let ios = here.deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path, ios.appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-settings-identity", "-uitest-now-v2", "-rivolt.appearance", mode]
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let screenshot = app.screenshot()
        let a = XCTAttachment(screenshot: screenshot)
        a.name = name
        a.lifetime = .keepAlways
        add(a)
        try? FileManager.default.createDirectory(atPath: "/tmp/claude-501/shots", withIntermediateDirectories: true)
        try? screenshot.pngRepresentation.write(to: URL(fileURLWithPath: "/tmp/claude-501/shots/\(name).png"))
    }

    private func run(_ mode: String) {
        let app = launch(mode)
        let button = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 20), "the account's circle is in the top bar")
        shot(app, "settings-top-bar-\(mode)")
        button.tap()
        let identity = app.descendants(matching: .any)["settings-identity"].firstMatch
        XCTAssertTrue(identity.waitForExistence(timeout: 10), "Settings starts with who is signed in")
        XCTAssertTrue(identity.label.contains("sample-owner"), identity.label)
        let connected = NSPredicate(format: "label CONTAINS %@", "Rivian connected · 120 days left")
        expectation(for: connected, evaluatedWith: identity)
        waitForExpectations(timeout: 10)
        shot(app, "settings-list-\(mode)")
        let picker = app.descendants(matching: .any)["appearance-picker"].firstMatch
        XCTAssertFalse(picker.exists && picker.frame.minY < app.staticTexts["Rivian account"].frame.minY, "the name card is directly above Account")
        let planning = app.staticTexts["Planning and costs"].firstMatch
        for _ in 0..<8 {
            if planning.exists && planning.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(planning.exists && planning.isHittable, "Trip planner is a group of its own")
        for _ in 0..<8 {
            if picker.exists && picker.isHittable { break }
            app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(picker.exists && picker.isHittable, "Auto, Light and Dark are in the App group")
        shot(app, "settings-list-scrolled-\(mode)")
    }

    func testSettingsStartsWithWhoIsSignedInDark() { run("dark") }
    func testSettingsStartsWithWhoIsSignedInLight() { run("light") }
}
