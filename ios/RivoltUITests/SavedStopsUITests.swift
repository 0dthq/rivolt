import XCTest

/// The stops of a saved trip: there when it opens, after planning it again, and after saving it; and gone when another trip opens.
final class SavedStopsUITests: XCTestCase {
    private func reach(_ e: XCUIElement, in app: XCUIApplication, _ what: String) {
        XCTAssertTrue(e.waitForExistence(timeout: 20), what)
        // Each question costs a look at the whole screen, a quarter of a second on GitHub's Macs: none once it can be tapped.
        var swipes = 0
        while swipes < 34, !e.isHittable { swipes < 14 ? app.swipeUp(velocity: .slow) : app.swipeDown(velocity: .slow); swipes += 1 }
        // Half behind the tab bar counts as hittable, but a tap in its middle lands on the bar.
        let bar = app.buttons["Plan"].firstMatch.frame.minY - 12
        swipes = 0
        while swipes < 4, e.frame.maxY > bar { app.swipeUp(velocity: .slow); swipes += 1 }
        XCTAssertTrue(e.isHittable, what)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func launched(_ appearance: String, _ more: [String] = [], holdSave: String? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment["RIVOLT_UITEST_HOLD_SAVE"] = holdSave
        app.launchArguments += ["-uitest-saved-stops", "-rivolt.appearance", appearance] + more
        app.launch()
        let tab = app.buttons["Plan"].firstMatch
        tab.tapTab()
        return app
    }

    private func edit(_ app: XCUIApplication) {
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20), app.debugDescription)
        edit.tap()
        XCTAssertTrue(app.buttons["Save as a new trip"].firstMatch.waitForExistence(timeout: 20))
    }

    /// Opens a saved trip and goes to the page with everything on it.
    private func open(_ name: String, in app: XCUIApplication, onScreen: () -> Void = {}) {
        // A plan that arrives goes back to the map; the list is on the page behind Edit.
        if !app.buttons[name].firstMatch.exists, app.buttons["Edit"].firstMatch.exists { edit(app) }
        reach(app.buttons[name].firstMatch, in: app, name)
        app.buttons[name].firstMatch.tap()
        onScreen()
        edit(app)
    }

    func testTheDriveOnSwitchIsOnASavedTrip() {
        for appearance in ["light", "dark"] {
            let app = launched(appearance)
            open("Seattle to Spokane", in: app)
            let driveOn = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Tell me when I can drive on'")).firstMatch
            reach(driveOn, in: app, "the drive-on switch")
            shot(app, "next-stop-\(appearance)")
            // The knob itself: a tap in the middle of the row lands on the words and turns nothing.
            driveOn.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5)).tap()
            expectation(for: NSPredicate(format: "value == '1'"), evaluatedWith: driveOn)
            waitForExpectations(timeout: 10)
            shot(app, "next-stop-on-\(appearance)")
            app.terminate()
        }
    }

    private func walkNights(_ appearance: String) {
        let app = launched(appearance), name = "Two days to Spokane"
        open(name, in: app)
        XCTAssertTrue(app.buttons["Back to one day"].firstMatch.exists)
        reach(app.buttons["Plan the trip"].firstMatch, in: app, "the form's Plan button")
        app.buttons["Plan the trip"].firstMatch.tap()
        edit(app)
        let night = app.buttons["Back to one day"].firstMatch, fewer = app.buttons["Update without it"].firstMatch
        /// Taps Update, which asks, and says no: nothing is saved.
        func refuse(_ picture: String) {
            let update = app.buttons["Update \u{201C}\(name)\u{201D}"].firstMatch
            reach(update, in: app, "Update")
            update.tap()
            XCTAssertTrue(fewer.waitForExistence(timeout: 10), "a night would go: asked first")
            shot(app, "\(picture)-\(appearance)")
            let cancel = app.buttons["Cancel"].firstMatch
            if cancel.exists { cancel.tap() } else { app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.08)).tap() }
            XCTAssertTrue(fewer.waitForNonExistence(timeout: 10))
            XCTAssertFalse(app.staticTexts["Saved as \u{201C}\(name)\u{201D}."].exists)
        }
        refuse("saved-night-asked")
        open(name, in: app)
        XCTAssertTrue(night.exists, "planned again: the saved trip still has its night")
        reach(night, in: app, "Back to one day")
        shot(app, "saved-night-kept-\(appearance)")
        guard appearance == "dark" else { return } // the rest is the same in light
        night.tap()
        XCTAssertTrue(night.waitForNonExistence(timeout: 10), "the plan of the whole way in one day is on screen")
        refuse("saved-night-one-day")
        open(name, in: app)
        XCTAssertTrue(night.exists, "back to one day: the saved trip still has its night")
    }

    /// Said yes: it is saved without its night.
    func testAnUpdateThatWasConfirmedSavesTheTripWithoutItsNight() {
        let app = launched("dark"), name = "Two days to Spokane"
        let night = app.buttons["Back to one day"].firstMatch, fewer = app.buttons["Update without it"].firstMatch
        open(name, in: app)
        reach(night, in: app, "Back to one day")
        night.tap()
        let update = app.buttons["Update \u{201C}\(name)\u{201D}"].firstMatch
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(fewer.waitForExistence(timeout: 10))
        fewer.tap()
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}\(name)\u{201D}."].waitForExistence(timeout: 10))
        open(name, in: app)
        XCTAssertFalse(night.exists)
    }

    /// A form that was changed is planned again before anything is saved.
    func testAChangedFormIsPlannedAgainBeforeItIsSaved() {
        let app = launched("dark"), said = app.staticTexts["The trip was changed after this plan was made. Plan it again to save it."]
        open("Seattle to Spokane", in: app)
        let update = app.buttons["Update \u{201C}Seattle to Spokane\u{201D}"].firstMatch, more = app.steppers.firstMatch.buttons["Increment"].firstMatch
        XCTAssertTrue(update.isEnabled)
        XCTAssertFalse(said.exists)
        reach(more, in: app, "the arrival battery's plus")
        more.tap()
        reach(said, in: app, "said beside Update")
        XCTAssertFalse(update.isEnabled)
        shot(app, "saved-plan-again-dark")
        reach(app.buttons["Plan the trip"].firstMatch, in: app, "the form's Plan button")
        app.buttons["Plan the trip"].firstMatch.tap()
        edit(app)
        XCTAssertFalse(said.exists)
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}Seattle to Spokane\u{201D}."].waitForExistence(timeout: 10))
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
        guard appearance == "dark" else { return } // the rest is the same in light
        let update = app.buttons["Update \u{201C}Seattle to Spokane\u{201D}"].firstMatch
        reach(update, in: app, "Update")
        update.tap()
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}Seattle to Spokane\u{201D}."].waitForExistence(timeout: 10))
        open("Long way to Spokane", in: app)
        XCTAssertFalse(stop.exists, "another trip opens without it")
        open("Seattle to Spokane", in: app)
        XCTAssertTrue(stop.exists, "and it was saved with the trip")
    }

    func testASaveThatIsStillRunningLeavesTheNextTripAlone() {
        // The save is held until the other trip is on screen: opening a trip clears what was said about a save that has finished.
        let release = NSTemporaryDirectory() + "release-save-" + UUID().uuidString
        let app = launched("dark", holdSave: release)
        open("Seattle to Spokane", in: app)
        let first = app.buttons["Update \u{201C}Seattle to Spokane\u{201D}"].firstMatch
        reach(first, in: app, "Update")
        first.tap()
        // Released between the tap and the way back to the form: "Save as a new trip" is not there while a save runs.
        open("Two days to Spokane", in: app) {
            XCTAssertTrue(FileManager.default.createFile(atPath: release, contents: nil), "the save may answer now")
        }
        XCTAssertTrue(app.staticTexts["Saved as \u{201C}Seattle to Spokane\u{201D}."].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Update \u{201C}Two days to Spokane\u{201D}"].firstMatch.exists, "Update is about the trip on screen")
        XCTAssertFalse(first.exists)
        reach(app.buttons["Update \u{201C}Two days to Spokane\u{201D}"].firstMatch, in: app, "Update")
        shot(app, "saved-other-trip-dark")
    }

    func testAStopCannotGoWhileANightIsPlanned() {
        let app = launched("dark", ["-uitest-slow"])
        open("Long way to Spokane", in: app)
        let remove = app.buttons["Remove Example Diner from the route"].firstMatch, sleep = app.buttons["Find a place to sleep"].firstMatch
        XCTAssertTrue(remove.isEnabled)
        reach(sleep, in: app, "Find a place to sleep")
        sleep.tap()
        let stay = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Example Hotel")).firstMatch
        reach(stay, in: app, "a stay")
        stay.tap()
        XCTAssertTrue(app.staticTexts["Asking the planner\u{2026}"].waitForExistence(timeout: 5))
        XCTAssertTrue(remove.exists)
        XCTAssertFalse(remove.isEnabled, "not while the night is planned")
        XCTAssertTrue(app.buttons["Back to one day"].firstMatch.waitForExistence(timeout: 20))
    }

    /// What a trip was saved with and the form doesn't show is said on the plan, and the plan can be made without it.
    private func walkSettings(_ appearance: String) {
        let app = launched(appearance), said = app.staticTexts["Planned as saved: avoiding tolls."].firstMatch, without = app.buttons["Plan without the saved settings"].firstMatch
        open("Long way to Spokane", in: app)
        reach(said, in: app, "said on the plan")
        reach(without, in: app, "the way out of it")
        shot(app, "saved-settings-\(appearance)")
        guard appearance == "dark" else { return } // the rest is the same in light
        without.tap()
        XCTAssertTrue(said.waitForNonExistence(timeout: 20))
        XCTAssertFalse(without.exists)
        open("Seattle to Spokane", in: app)
        XCTAssertFalse(said.exists, "another trip has no such settings")
    }

    override func setUp() { continueAfterFailure = true }

    func testSavedSettingsAreSaidDark() { walkSettings("dark") }
    func testSavedSettingsAreSaidLight() { walkSettings("light") }
    func testASavedTripKeepsItsStopsDark() { walk("dark") }
    func testASavedTripKeepsItsStopsLight() { walk("light") }
    func testAnUpdateAsksBeforeANightGoesDark() { walkNights("dark") }
    func testAnUpdateAsksBeforeANightGoesLight() { walkNights("light") }
}
