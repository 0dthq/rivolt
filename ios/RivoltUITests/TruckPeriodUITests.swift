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

    /// A saved choice of dates in two years: its words are too long to share a line with a title on any phone, and they are the same on every day
    /// the test runs. (The picker's labels for a month and for "last 30 days" are not: "Dec 1 – Dec 30" fits where "Nov 30 – Dec 29" didn't.)
    private let dates = ["-rivolt.period", "<" + Data(#"{"kind":"custom","offset":0,"from":"2025-11-28","to":"2026-12-27"}"#.utf8).map { String(format: "%02x", $0) }.joined() + ">"]

    private func datesPicker(_ q: XCUIElementQuery) -> XCUIElementQuery { q.matching(NSPredicate(format: "label BEGINSWITH 'November 28 to'")) }

    private func bring(_ heading: XCUIElement, up app: XCUIApplication) {
        for _ in 0..<20 { if heading.isHittable && heading.frame.maxY < app.frame.height * 0.7 { break }; app.swipeUp(velocity: .slow) }
    }

    /// The first accessibility text size: "All time" fits beside the card's title and the dates don't, on a 402 pt phone and on a 440 pt one.
    func testTheSheetStaysOpenWhenANewLabelMovesThePicker() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityM"] + dates
        app.launch()
        let tab = app.buttons["Truck"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()
        let heading = app.staticTexts["Sleep and idle-awake"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20))
        bring(heading, up: app)
        let picker = shown(datesPicker(app.buttons))
        XCTAssertGreaterThan(picker.frame.midY, heading.frame.maxY, "the dates are on their own line")

        picker.tap()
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
        if let look = ProcessInfo.processInfo.environment["AX_APPEARANCE"] { app.launchArguments += ["-rivolt.appearance", look] }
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

    /// The same in Now's month strip: its title is the period too, so dates put the picker under it, and a month takes it back beside the title.
    func testTheSheetStaysOpenOnNowWhenARangeMovesThePicker() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"] + dates
        app.launch()
        let strip = app.descendants(matching: .any)["now-month"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 30), "the month strip is there")
        let picker = datesPicker(strip.buttons).firstMatch, heading = strip.staticTexts.firstMatch
        for _ in 0..<15 { if picker.isHittable && picker.frame.maxY < app.frame.height * 0.8 { break }; app.swipeUp(velocity: .slow) }
        XCTAssertGreaterThan(picker.frame.midY, heading.frame.maxY, "the dates are on their own line")

        picker.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        // This also leaves the month as the kept choice for the tests after this one.
        app.buttons["Month"].firstMatch.tap()
        XCTAssertFalse(done.waitForNonExistence(timeout: 2), "the sheet stays open when the picker moves beside the title")
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        let title = strip.staticTexts["This month"].firstMatch, back = app.buttons["Previous month"].firstMatch
        XCTAssertLessThan(abs(back.frame.midY - title.frame.midY), 20)
    }
}
