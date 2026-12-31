import XCTest

/// A tapped trip recap opens its trip: from a launch, and while the saved list isn't on screen.
final class NotificationTapUITests: XCTestCase {
    private func app(_ environment: [String: String]) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment.merge(environment) { _, new in new }
        app.launch()
        return app
    }

    func testARecapTapThatStartsTheAppOpensTheTrip() {
        let app = app(["RIVOLT_UITEST_TAP": "/plan?trip=00000000-0000-4000-8000-0000000000a1"])
        XCTAssertTrue(app.buttons["Edit"].firstMatch.waitForExistence(timeout: 30), "the trip's map is on screen")
    }

    func testARecapTapIsAnsweredWhileTheMapIsUp() {
        let file = NSTemporaryDirectory() + "uitest-tap-" + UUID().uuidString
        let app = app(["RIVOLT_UITEST_TAP_FILE": file])
        let plan = app.buttons["Plan"].firstMatch
        XCTAssertTrue(plan.waitForExistence(timeout: 20))
        plan.tapTab()
        let trip = app.buttons["Seattle to Spokane"].firstMatch
        XCTAssertTrue(trip.waitForExistence(timeout: 20))
        trip.tap()
        XCTAssertTrue(app.buttons["Edit"].firstMatch.waitForExistence(timeout: 20), "the map is up, not the list")
        XCTAssertNoThrow(try "/plan?trip=00000000-0000-4000-8000-0000000000ff".write(toFile: file, atomically: true, encoding: .utf8))
        XCTAssertTrue(app.alerts["That trip isn't in your saved trips any more."].waitForExistence(timeout: 20), "the tap is answered")
    }
}
