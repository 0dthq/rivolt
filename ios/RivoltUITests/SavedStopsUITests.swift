import XCTest

/// The stops of a saved trip: there when it opens, after planning it again, and after saving it; and gone when another trip opens.
final class SavedStopsUITests: XCTestCase {
    private func reach(_ e: XCUIElement, in app: XCUIApplication, _ what: String) {
        XCTAssertTrue(e.waitForExistence(timeout: 20), what)
        for _ in 0..<14 where !e.isHittable { app.swipeUp(velocity: .slow) }
        for _ in 0..<20 where !e.isHittable { app.swipeDown(velocity: .slow) }
        // Half behind the tab bar counts as hittable, but a tap in its middle lands on the bar.
        let bar = app.buttons["Plan"].firstMatch.frame.minY - 12
        for _ in 0..<4 where e.frame.maxY > bar { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(e.isHittable, what)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func launched(_ appearance: String) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-saved-stops", "-rivolt.appearance", appearance]
        app.launch()
        let tab = app.buttons["Plan"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        return app
    }

    private func edit(_ app: XCUIApplication) {
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20), app.debugDescription)
        edit.tap()
        XCTAssertTrue(app.buttons["Save as a new trip"].firstMatch.waitForExistence(timeout: 20))
    }

    /// Opens a saved trip and goes to the page with everything on it.
    private func open(_ name: String, in app: XCUIApplication) {
        reach(app.buttons[name].firstMatch, in: app, name)
        app.buttons[name].firstMatch.tap()
        edit(app)
    }

    private func walkNights(_ appearance: String) {
        let app = launched(appearance), name = "Two days to Spokane"
        open(name, in: app)
        XCTAssertTrue(app.buttons["Back to one day"].firstMatch.exists)
        reach(app.buttons["Plan the trip"].firstMatch, in: app, "the form's Plan button")
        app.buttons["Plan the trip"].firstMatch.tap()
        edit(app)
        let update = app.buttons["Update \u{201C}\(name)\u{201D}"].firstMatch
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(app.buttons["Update with fewer nights"].firstMatch.waitForExistence(timeout: 10), "a night would go: asked first")
        shot(app, "saved-night-asked-\(appearance)")
        let cancel = app.buttons["Cancel"].firstMatch
        if cancel.exists { cancel.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap() }
        XCTAssertTrue(app.buttons["Update with fewer nights"].firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["Saved as \u{201C}\(name)\u{201D}."].exists)
        open(name, in: app)
        XCTAssertTrue(app.buttons["Back to one day"].firstMatch.exists, "the saved trip still has its night")
        reach(app.buttons["Back to one day"].firstMatch, in: app, "Back to one day")
        shot(app, "saved-night-kept-\(appearance)")
    }

    private func walk(_ appearance: String) {
        let app = launched(appearance)
        let stop = app.buttons["Remove Example Diner from the route"].firstMatch
        open("Seattle to Spokane", in: app)
        XCTAssertTrue(stop.exists, "the saved stop is there when the trip opens")
        if stop.exists { reach(stop, in: app, "the stop"); shot(app, "saved-stop-opened-\(appearance)") }
        reach(app.buttons["Plan the trip"].firstMatch, in: app, "the form's Plan button")
        app.buttons["Plan the trip"].firstMatch.tap()
        edit(app)
        XCTAssertTrue(stop.exists, "and after planning the trip again")
        if stop.exists { reach(stop, in: app, "the stop"); shot(app, "saved-stop-replanned-\(appearance)") }
        let update = app.buttons["Update \u{201C}Seattle to Spokane\u{201D}"].firstMatch
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}Seattle to Spokane\u{201D}."].waitForExistence(timeout: 10))
        open("Long way to Spokane", in: app)
        XCTAssertFalse(stop.exists, "another trip opens without it")
        open("Seattle to Spokane", in: app)
        XCTAssertTrue(stop.exists, "and it was saved with the trip")
    }

    override func setUp() { continueAfterFailure = true }

    func testASavedTripKeepsItsStopsDark() { walk("dark") }
    func testASavedTripKeepsItsStopsLight() { walk("light") }
    func testAnUpdateAsksBeforeANightGoesDark() { walkNights("dark") }
    func testAnUpdateAsksBeforeANightGoesLight() { walkNights("light") }
}
