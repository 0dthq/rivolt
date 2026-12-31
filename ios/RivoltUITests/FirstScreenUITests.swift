import XCTest

/// The signed-out first screen on a phone: the truck, then the demo, then the way to an account, all without a scroll.
final class FirstScreenUITests: XCTestCase {
    func testTheDemoIsOfferedBeforeTheAccount() {
        let app = XCUIApplication()
        app.launchArguments = ["-rivolt-preview", "signin"]
        app.launch()
        let demo = app.buttons["Try the demo truck"], start = app.buttons["Create account or sign in"]
        XCTAssertTrue(demo.waitForExistence(timeout: 20))
        XCTAssertTrue(start.exists)
        XCTAssertTrue(demo.isHittable && start.isHittable, "both fit on the screen")
        let truck = app.descendants(matching: .any)["now-car-sketch"].firstMatch
        XCTAssertTrue(truck.exists)
        XCTAssertLessThan(truck.frame.maxY, demo.frame.minY)
        XCTAssertLessThan(demo.frame.maxY, start.frame.minY, "look around first, then the account")
        let own = app.buttons["Use your own server"], field = app.textFields["Server address"]
        XCTAssertTrue(own.isHittable, "the last line fits too")
        XCTAssertGreaterThan(own.frame.minY, app.staticTexts["Not affiliated with Rivian."].frame.maxY)
        XCTAssertFalse(field.exists)
        own.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
    }

    /// A wrong address says so where the person is looking: on the screen and above the keyboard.
    func testAWrongServerAddressSaysSoInSight() {
        let app = XCUIApplication()
        app.launchArguments = ["-rivolt-preview", "signin"]
        app.launch()
        let own = app.buttons["Use your own server"], field = app.textFields["Server address"]
        XCTAssertTrue(own.waitForExistence(timeout: 20))
        own.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        field.typeText("http://rivolt.example.com")
        let keyboard = app.keyboards.firstMatch
        // The element is there before the keyboard is: only one that covers part of the screen counts.
        let up = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in keyboard.exists && keyboard.frame.minY < app.frame.maxY - 100 }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [up], timeout: 5), .completed, "the keyboard is on the screen")
        let above = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in field.frame.maxY <= keyboard.frame.minY }, object: nil)
        let seen = XCTWaiter.wait(for: [above], timeout: 5)
        picture("typed")
        XCTAssertEqual(seen, .completed, "the page moves the field above the keyboard: field \(field.frame), keyboard \(keyboard.frame)")
        app.typeText("\n")
        let error = app.staticTexts.containing(NSPredicate(format: "label CONTAINS[c] 'https://'")).firstMatch
        XCTAssertTrue(error.waitForExistence(timeout: 5))
        picture("error")
        XCTAssertGreaterThan(error.frame.minY, field.frame.maxY, "right under the field")
        let bottom = keyboard.exists ? keyboard.frame.minY : app.frame.maxY
        XCTAssertLessThan(error.frame.maxY, bottom, "in sight")
        XCTAssertTrue(error.isHittable)
    }

    private func picture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
