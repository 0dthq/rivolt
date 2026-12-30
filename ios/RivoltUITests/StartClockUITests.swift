import XCTest

/// "Leave at" on the clock where the trip starts: the form says whose clock it is when it isn't the phone's.
final class StartClockUITests: XCTestCase {
    private func leaveAt(_ appearance: String) {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-start-clock", "-rivolt.appearance", appearance]
        app.launch()
        let tab = app.buttons["Plan"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let trip = app.buttons["Seattle to Spokane"].firstMatch
        XCTAssertTrue(trip.waitForExistence(timeout: 20))
        for _ in 0..<5 { if trip.isHittable { break }; app.swipeUp(velocity: .slow) }
        trip.tap()
        let edit = app.buttons["Edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20), app.debugDescription)
        edit.tap()
        let now = app.switches["Leave now"].firstMatch
        XCTAssertTrue(now.waitForExistence(timeout: 20))
        XCTAssertFalse(app.staticTexts["leave-at-clock"].exists, "leaving now names no clock")
        now.switches.firstMatch.tap()
        let note = app.staticTexts["leave-at-clock"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 20))
        XCTAssertTrue(note.label.hasPrefix("start's time ("), note.label)
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = "leave-at-\(appearance)"
        a.lifetime = .keepAlways
        add(a)
    }

    func testTheLeaveTimeSaysItIsTheStartsClockDark() { leaveAt("dark") }
    func testTheLeaveTimeSaysItIsTheStartsClockLight() { leaveAt("light") }
}
