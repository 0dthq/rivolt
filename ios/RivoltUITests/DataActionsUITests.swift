import XCTest

/// Export, delete older history and delete the account, all in the app: each asks for a new sign-in first (here the fixture browser says yes).
final class DataActionsUITests: XCTestCase {
    private func launch(_ environment: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment.merge(environment) { $1 }
        app.launchArguments += ["-rivolt.review.days", "()"]
        app.launch()
        return app
    }

    private func words(_ s: String, in app: XCUIApplication) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", s)).firstMatch
    }

    private func reach(_ e: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<12 where !(e.exists && e.isHittable) { app.swipeUp(velocity: .slow) }
        XCTAssertTrue(e.exists && e.isHittable)
    }

    private func open(_ row: String, in app: XCUIApplication) {
        let settings = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 20))
        settings.tap()
        let b = app.buttons[row].firstMatch
        XCTAssertTrue(b.waitForExistence(timeout: 10) || app.navigationBars["Settings"].exists)
        reach(b, in: app)
        b.tap()
    }

    func testAPasskeyIsAddedAndOneIsRemoved() {
        let app = launch()
        open("Passkeys", in: app)
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Example laptop'")).firstMatch.waitForExistence(timeout: 10))
        let field = app.secureTextFields["passkey.password"], add = app.buttons["passkey.add"]
        reach(field, in: app)
        field.tap()
        field.typeText("wrong\n")
        XCTAssertTrue(words("That password isn't right.", in: app).waitForExistence(timeout: 10))
        XCTAssertFalse(add.isEnabled, "the password left the field")
        field.tap()
        field.typeText("sample\n")
        XCTAssertTrue(words("Added “Example iPhone”", in: app).waitForExistence(timeout: 10))
        let remove = app.buttons["Remove Example laptop"]
        for _ in 0..<6 where !remove.isHittable { app.swipeDown(velocity: .slow) }
        XCTAssertTrue(remove.isHittable)
        XCTAssertTrue(app.buttons["Remove Example iPhone"].exists, "the list was read again")
        remove.tap()
        XCTAssertTrue(app.buttons["Remove passkey"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Remove passkey"].firstMatch.tap()
        XCTAssertTrue(words("Removed “Example laptop”", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(remove.waitForNonExistence(timeout: 10))
    }

    func testAllOtherDevicesAreSignedOutAtOnce() {
        let app = launch()
        open("Signed-in devices", in: app)
        XCTAssertTrue(app.buttons["Sign out Example browser"].waitForExistence(timeout: 10))
        let all = app.buttons["devices.sign-out-others"]
        reach(all, in: app)
        all.tap()
        XCTAssertTrue(app.buttons["Sign out all others"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Sign out all others"].firstMatch.tap()
        XCTAssertTrue(words("Signed out 1 other device.", in: app).waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["Sign out Example browser"].exists)
        XCTAssertFalse(all.exists, "nobody else is left to sign out")
    }

    func testExportEndsInTheShareSheet() {
        let app = launch()
        open("Export your data", in: app)
        let start = app.buttons["export.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        start.tap()
        XCTAssertTrue(app.otherElements["ActivityListView"].waitForExistence(timeout: 20), "the file goes to the system share sheet")
    }

    func testDeletingHistoryNeedsTheBoxAndSaysWhatWent() {
        let app = launch()
        open("Delete older history", in: app)
        let start = app.buttons["delete-history.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertFalse(start.isEnabled, "the button waits for the box")
        app.switches["delete-history.agree"].firstMatch.tap()
        reach(start, in: app)
        start.tap()
        XCTAssertTrue(words("Deleted 12 drives, 1 charge and 3,400 telemetry samples.", in: app).waitForExistence(timeout: 20))
        XCTAssertFalse(start.isEnabled, "another one needs the box again")
    }

    func testADeleteWithNoAnswerIsCheckedNotRepeated() {
        let app = launch(["RIVOLT_UITEST_STEPUP": "noanswer"])
        open("Delete older history", in: app)
        XCTAssertTrue(app.buttons["delete-history.start"].waitForExistence(timeout: 10))
        app.switches["delete-history.agree"].firstMatch.tap()
        reach(app.buttons["delete-history.start"], in: app)
        app.buttons["delete-history.start"].tap()
        XCTAssertTrue(words("The delete may still be running.", in: app).waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["delete-history.start"].exists)
        app.buttons["delete-history.check"].tap()
        XCTAssertTrue(words("Nothing from before", in: app).waitForExistence(timeout: 20))
    }

    func testDeletingTheAccountEndsOnTheSignInScreen() {
        let app = launch()
        open("Delete account", in: app)
        let start = app.buttons["delete-account.start"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        XCTAssertFalse(start.isEnabled)
        let agree = app.switches["delete-account.agree"].firstMatch
        reach(agree, in: app)
        agree.tap()
        reach(start, in: app)
        start.tap()
        XCTAssertTrue(words("Your account was deleted.", in: app).waitForExistence(timeout: 20))
    }

    func testSomeoneWhoDeclinesTheTermsCanStillExportAndDelete() {
        let app = launch(["RIVOLT_UITEST_TERMS": "updated", "RIVOLT_UITEST_NO_TRUCK": "unlinked"])
        XCTAssertTrue(app.buttons["terms.export"].waitForExistence(timeout: 20))
        app.buttons["terms.export"].tap()
        XCTAssertTrue(app.buttons["export.start"].waitForExistence(timeout: 10))
        app.buttons["Done"].firstMatch.tap()
        app.buttons["terms.delete"].tap()
        XCTAssertTrue(app.buttons["delete-account.start"].waitForExistence(timeout: 10))
    }
}
