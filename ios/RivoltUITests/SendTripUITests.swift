import XCTest

/// "Send to truck" on a planned trip. Every answer is made inside the app (`UITestFixtures`): nothing here reaches a server, let alone Rivian.
final class SendTripUITests: XCTestCase {
    private func open(_ appearance: String, _ name: String = "Seattle to Spokane", on: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += (on ? ["-uitest-send-trip"] : []) + ["-rivolt.appearance", appearance]
        app.launch()
        let tab = app.buttons["Plan"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let trip = app.buttons[name].firstMatch
        XCTAssertTrue(trip.waitForExistence(timeout: 20))
        for _ in 0..<5 where !trip.isHittable { app.swipeUp(velocity: .slow) }
        trip.tap()
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20), app.debugDescription)
        edit.tap() // the page with everything on it
        XCTAssertTrue(app.buttons["Save as a new trip"].firstMatch.waitForExistence(timeout: 20))
        return app
    }

    private func reach(_ e: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<12 where !(e.exists && e.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(e.exists && e.isHittable, app.debugDescription)
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func sendOnce(_ appearance: String) {
        let app = open(appearance)
        let button = app.buttons["Send to truck"].firstMatch
        reach(button, in: app)
        shot(app, "send-button-\(appearance)")
        button.tap()
        let ask = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Send this trip to '")).firstMatch
        XCTAssertTrue(ask.waitForExistence(timeout: 5))
        let send = app.buttons["Send"].firstMatch
        reach(send, in: app)
        shot(app, "send-confirm-\(appearance)")
        XCTAssertFalse(app.staticTexts["send-to-truck-answer"].exists, "nothing is sent before Send")
        send.tap()
        let answer = app.staticTexts["send-to-truck-answer"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 10))
        // The fixture accepts the first trip only, so a second request would read as refused.
        XCTAssertTrue(answer.label.hasPrefix("Rivian accepted the trip."), answer.label)
        reach(answer, in: app)
        shot(app, "send-answer-\(appearance)")
    }

    func testLookAtTheTripSendItOnceReadTheAnswerDark() { sendOnce("dark") }
    func testLookAtTheTripSendItOnceReadTheAnswerLight() { sendOnce("light") }

    func testEachDayHasItsOwn() {
        let app = open("dark", "Two days to Spokane")
        XCTAssertTrue(app.buttons["Send to truck"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertEqual(app.buttons.matching(identifier: "Send to truck").count, 2)
        let button = app.buttons["Send to truck"].firstMatch
        for _ in 0..<12 where !button.isHittable { app.swipeDown(velocity: .slow) }
        if !button.isHittable { reach(button, in: app) }
        shot(app, "send-day-button-dark")
        button.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Send this trip to '")).firstMatch.waitForExistence(timeout: 5))
        reach(app.buttons["Send"].firstMatch, in: app)
        shot(app, "send-day-confirm-dark")
        XCTAssertEqual(app.buttons.matching(identifier: "Send to truck").count, 1, "the other day's is untouched")
    }

    func testNoButtonWithTheSwitchOff() {
        let app = open("dark", on: false)
        for _ in 0..<8 { app.swipeUp(velocity: .fast) }
        XCTAssertFalse(app.buttons["Send to truck"].exists)
    }
}
