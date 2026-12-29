import XCTest

/// The stops of a saved trip: there when it opens, after planning it again, and after saving it; and gone when another trip opens.
final class SavedStopsUITests: XCTestCase {
    private func reach(_ e: XCUIElement, in app: XCUIApplication, _ what: String) {
        XCTAssertTrue(e.waitForExistence(timeout: 20), what)
        for _ in 0..<14 where !e.isHittable { app.swipeUp(velocity: .slow) }
        for _ in 0..<20 where !e.isHittable { app.swipeDown(velocity: .slow) }
        XCTAssertTrue(e.isHittable, what)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func walk(_ appearance: String) {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-saved-stops", "-rivolt.appearance", appearance]
        app.launch()
        let tab = app.buttons["Plan"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let stop = app.buttons["Remove Example Diner from the route"].firstMatch
        /// Opens a saved trip and goes to the page with everything on it.
        func open(_ name: String) {
            reach(app.buttons[name].firstMatch, in: app, name)
            app.buttons[name].firstMatch.tap()
            edit()
        }
        func edit() {
            let edit = app.buttons["Edit"].firstMatch
            XCTAssertTrue(edit.waitForExistence(timeout: 20), app.debugDescription)
            edit.tap()
            XCTAssertTrue(app.buttons["Save as a new trip"].firstMatch.waitForExistence(timeout: 20))
        }
        open("Seattle to Spokane")
        XCTAssertTrue(stop.exists, "the saved stop is there when the trip opens")
        if stop.exists { reach(stop, in: app, "the stop"); shot(app, "saved-stop-opened-\(appearance)") }
        reach(app.buttons["Plan the trip"].firstMatch, in: app, "the form's Plan button")
        app.buttons["Plan the trip"].firstMatch.tap()
        edit()
        XCTAssertTrue(stop.exists, "and after planning the trip again")
        if stop.exists { reach(stop, in: app, "the stop"); shot(app, "saved-stop-replanned-\(appearance)") }
        let update = app.buttons["Update \u{201C}Seattle to Spokane\u{201D}"].firstMatch
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}Seattle to Spokane\u{201D}."].waitForExistence(timeout: 10))
        open("Long way to Spokane")
        XCTAssertFalse(stop.exists, "another trip opens without it")
        open("Seattle to Spokane")
        XCTAssertTrue(stop.exists, "and it was saved with the trip")
    }

    override func setUp() { continueAfterFailure = true }

    func testASavedTripKeepsItsStopsDark() { walk("dark") }
    func testASavedTripKeepsItsStopsLight() { walk("light") }
}
