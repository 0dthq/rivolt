import XCTest

/// Throwaway: the 1.6.0 wording screens, today and new. Not committed.
final class ZzTextShotsUITests: XCTestCase {
    private func launch(noTruck: String, billing: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment["RIVOLT_UITEST_NO_TRUCK"] = noTruck
        if billing { app.launchEnvironment["RIVOLT_UITEST_BILLING"] = "1" }
        app.launchArguments += ["-rivolt.appearance", "dark"]
        app.launch()
        return app
    }

    private func shot(_ name: String) {
        let which = #filePath.contains("ios-parity-today") ? "today" : "new"
        let out = "/private/tmp/claude-501/s/989167500475/scratchpad/ios-parity/text-shots"
        Thread.sleep(forTimeInterval: 2)
        try? XCUIScreen.main.screenshot().pngRepresentation.write(to: URL(fileURLWithPath: "\(out)/\(which)-\(name).png"))
    }

    private func scrolled(_ app: XCUIApplication, _ name: String, _ pages: Int) {
        for i in 0..<pages {
            shot("\(name)-\(i)")
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.80))
            from.press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.25)), withVelocity: .slow, thenHoldForDuration: 0.3)
        }
    }

    func testConnect() {
        let app = launch(noTruck: "unlinked")
        let open = app.buttons["connect.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 40))
        scrolled(app, "connect", 2)
        app.swipeDown(); app.swipeDown()
        open.tap()
        XCTAssertTrue(app.textFields["rivian.email"].waitForExistence(timeout: 10))
        shot("signin-0")
    }

    func testPaywall() {
        let app = launch(noTruck: "none", billing: true)
        let pro = app.buttons["Rivolt Pro"].firstMatch
        XCTAssertTrue(pro.waitForExistence(timeout: 40))
        pro.tap()
        XCTAssertTrue(app.buttons["Restore purchases"].firstMatch.waitForExistence(timeout: 20))
        scrolled(app, "paywall", 3)
    }

    func testDemo() {
        let app = launch(noTruck: "unlinked")
        let demo = app.buttons["Try the demo truck first"]
        XCTAssertTrue(demo.waitForExistence(timeout: 40))
        demo.tap()
        XCTAssertTrue(app.buttons["Money"].firstMatch.waitForExistence(timeout: 30))
        for tab in ["Money", "Activity", "Truck", "Plan"] {
            let b = app.buttons[tab].firstMatch
            if !b.exists { continue }
            b.tap()
            Thread.sleep(forTimeInterval: 3)
            scrolled(app, "demo-\(tab.lowercased())", tab == "Truck" ? 4 : 2)
        }
    }
}
