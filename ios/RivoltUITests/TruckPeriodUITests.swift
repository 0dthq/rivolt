import XCTest

/// Truck's period picker sits in the sleep card, the one card it is for, and not beside the page's title. Its sheet stays open there and on Now.
final class TruckPeriodUITests: XCTestCase {
    private func reads(_ trace: URL) -> Int {
        let text = (try? String(contentsOf: trace, encoding: .utf8)) ?? ""
        return text.split(separator: "\n").filter { $0.contains(" GET ") && $0.hasSuffix("/api/sleep-activity") }.count
    }

    /// The one a finger can reach: Now's page, with a picker of its own, stays alive behind Truck.
    private func shown(_ q: XCUIElementQuery) -> XCUIElement { q.allElementsBoundByIndex.first { $0.isHittable } ?? q.firstMatch }

    private func labelled(_ app: XCUIApplication, _ label: String) -> XCUIElementQuery { app.buttons.matching(NSPredicate(format: "label == %@", label)) }

    private func bring(_ heading: XCUIElement, up app: XCUIApplication) {
        for _ in 0..<20 where !(heading.isHittable && heading.frame.maxY < app.frame.height * 0.7) { app.swipeUp(velocity: .slow) }
    }

    /// The first accessibility text size: "All time" fits beside the card's title and a month doesn't, on a 402 pt phone and on a 440 pt one.
    func testTheSheetStaysOpenWhenANewLabelMovesThePicker() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM"]
        app.launch()
        let tab = app.buttons["Truck"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()
        let heading = app.staticTexts["Sleep and idle-awake"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20))
        bring(heading, up: app)
        XCTAssertGreaterThan(shown(labelled(app, "Previous month")).frame.midY, heading.frame.maxY, "a month is on its own line")

        shown(app.buttons.matching(NSPredicate(format: "label MATCHES '^[A-Z][a-z]+ [0-9]{4}$'"))).tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        for name in ["30 days", "Month", "Custom", "All time"] {
            app.buttons[name].firstMatch.tap()
            XCTAssertFalse(done.waitForNonExistence(timeout: 2), "the sheet stays open after \(name)")
        }
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        let allTime = shown(labelled(app, "all time"))
        XCTAssertLessThan(abs(allTime.frame.midY - heading.frame.midY), 30, "All time is beside the title")
        // The choice is kept on the phone: back to the month for the tests after this one.
        allTime.tap()
        app.buttons["Month"].firstMatch.tap()
        done.tap()
    }

    func testThePickerIsInTheSleepCardAndLoadsThePeriodPicked() {
        let trace = FileManager.default.temporaryDirectory.appendingPathComponent("truck-period-\(UUID().uuidString).txt")
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment["RIVOLT_UITEST_TRACE"] = trace.path
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2"]
        app.launch()
        let tab = app.buttons["Truck"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()

        let heading = app.staticTexts["Sleep and idle-awake"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "the sleep card is there")
        bring(heading, up: app)
        let backs = labelled(app, "Previous month").allElementsBoundByIndex.filter(\.isHittable)
        XCTAssertEqual(backs.count, 1, "one picker on the page")
        XCTAssertEqual(shown(labelled(app, "Previous month")).frame.midY, heading.frame.midY, accuracy: 60, "in the header of the sleep card")

        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "truck-period"; shot.lifetime = .keepAlways; add(shot)
        // Two read these days: this card, and the charts of Now, which stays alive behind Truck and shows the same period.
        func reach(_ n: Int) { let end = Date().addingTimeInterval(20); while reads(trace) < n && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) } }
        reach(2)
        let before = reads(trace)
        shown(labelled(app, "Previous month")).tap()
        XCTAssertTrue(shown(labelled(app, "Next month")).isEnabled, "the month before is shown")
        reach(before + 2)
        XCTAssertEqual(reads(trace), before + 2, "and its days are read, once for each")
    }

    /// The same in Now's month strip: its title is the period too, so a range of dates moves the picker under it.
    func testTheSheetStaysOpenOnNowWhenARangeMovesThePicker() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"]
        app.launch()
        let strip = app.descendants(matching: .any)["now-month"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 30), "the month strip is there")
        let title = strip.staticTexts["This month"].firstMatch, back = app.buttons["Previous month"].firstMatch
        for _ in 0..<15 where !(back.isHittable && back.frame.maxY < app.frame.height * 0.8) { app.swipeUp(velocity: .slow) }
        XCTAssertLessThan(abs(back.frame.midY - title.frame.midY), 20, "a month is beside the title")

        strip.buttons.matching(NSPredicate(format: "label MATCHES '^[A-Z][a-z]+ [0-9]{4}$'")).firstMatch.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        app.buttons["Custom"].firstMatch.tap()
        XCTAssertFalse(done.waitForNonExistence(timeout: 2), "the sheet stays open when the picker moves under the title")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        let range = strip.buttons.firstMatch
        XCTAssertGreaterThan(range.frame.midY, strip.staticTexts.firstMatch.frame.maxY, "a range of dates is on its own line")

        // And back to one line. This also leaves the month as the kept choice for the tests after this one.
        range.tap()
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        app.buttons["Month"].firstMatch.tap()
        XCTAssertFalse(done.waitForNonExistence(timeout: 2), "nor when it moves back")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        XCTAssertLessThan(abs(back.frame.midY - title.frame.midY), 20)
    }
}
