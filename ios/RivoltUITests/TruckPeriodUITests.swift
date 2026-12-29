import XCTest

/// Truck's period picker sits in the sleep card, the one card it is for, and not beside the page's title.
final class TruckPeriodUITests: XCTestCase {
    private func reads(_ trace: URL) -> Int {
        let text = (try? String(contentsOf: trace, encoding: .utf8)) ?? ""
        return text.split(separator: "\n").filter { $0.contains(" GET ") && $0.hasSuffix("/api/sleep-activity") }.count
    }

    /// Large (not accessibility) text, so that "All time" fits beside the card's title and a month doesn't, on every width of phone.
    func testTheSheetStaysOpenWhenANewLabelMovesThePicker() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-rivolt.review.days", "()", "-uitest-now-v2", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXL"]
        app.launch()
        let tab = app.buttons["Truck"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()
        let heading = app.staticTexts["Sleep and idle-awake"].firstMatch, back = app.buttons["Previous month"].firstMatch
        XCTAssertTrue(heading.waitForExistence(timeout: 20))
        for _ in 0..<20 where !(back.isHittable && back.frame.maxY < app.frame.height * 0.8) { app.swipeUp(velocity: .slow) }
        XCTAssertGreaterThan(back.frame.midY, heading.frame.maxY, "a month is on its own line")

        app.buttons.matching(NSPredicate(format: "label MATCHES '^[A-Z][a-z]+ [0-9]{4}$'")).firstMatch.tap()
        let done = app.buttons["Done"].firstMatch
        XCTAssertTrue(done.waitForExistence(timeout: 10))
        for name in ["30 days", "Month", "Custom", "All time"] {
            app.buttons[name].firstMatch.tap()
            XCTAssertFalse(done.waitForNonExistence(timeout: 2), "the sheet stays open after \(name)")
        }
        done.tap()
        XCTAssertTrue(done.waitForNonExistence(timeout: 10))
        let allTime = app.buttons["all time"].firstMatch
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

        let heading = app.staticTexts["Sleep and idle-awake"].firstMatch, back = app.buttons["Previous month"]
        XCTAssertTrue(heading.waitForExistence(timeout: 20), "the sleep card is there")
        XCTAssertEqual(back.count, 1, "one picker on the page")
        for _ in 0..<15 where !(back.firstMatch.isHittable && back.firstMatch.frame.maxY < app.frame.height * 0.8) { app.swipeUp(velocity: .slow) }
        XCTAssertEqual(back.firstMatch.frame.midY, heading.frame.midY, accuracy: 60, "in the header of the sleep card")

        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "truck-period"; shot.lifetime = .keepAlways; add(shot)
        let before = reads(trace)
        back.firstMatch.tap()
        XCTAssertTrue(app.buttons["Next month"].firstMatch.isEnabled, "the month before is shown")
        let end = Date().addingTimeInterval(20)
        while reads(trace) == before && Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.25)) }
        XCTAssertEqual(reads(trace), before + 1, "and its days are read")
    }
}
