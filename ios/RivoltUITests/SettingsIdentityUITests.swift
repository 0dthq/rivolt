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
        sleep(2)
        shot(app, "settings-top-bar-\(mode)")
        button.tap()
        let identity = app.descendants(matching: .any)["settings-identity"].firstMatch
        XCTAssertTrue(identity.waitForExistence(timeout: 10), "Settings starts with who is signed in")
        XCTAssertTrue(identity.label.contains("sample-owner"), identity.label)
        let connected = NSPredicate(format: "label CONTAINS %@", "Rivian connected · sign-in lasts 120 more days")
        expectation(for: connected, evaluatedWith: identity)
        waitForExpectations(timeout: 10)
        shot(app, "settings-list-\(mode)")
        app.swipeUp()
        shot(app, "settings-list-scrolled-\(mode)")
        XCTAssertTrue(app.staticTexts["Trip planner"].exists || app.staticTexts["TRIP PLANNER"].exists, "Trip planner is a group of its own")
    }

    func testSettingsStartsWithWhoIsSignedInDark() { run("dark") }
    func testSettingsStartsWithWhoIsSignedInLight() { run("light") }
}
