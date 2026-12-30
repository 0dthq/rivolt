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

    private func reach(_ e: XCUIElement, in app: XCUIApplication, up: Bool = false) {
        // Stop once it is there: a `for ... where` went on asking for the element through all twelve turns.
        for _ in 0..<12 {
            if e.exists && e.isHittable { break }
            up ? app.swipeDown(velocity: .slow) : app.swipeUp(velocity: .slow)
        }
        XCTAssertTrue(e.exists && e.isHittable)
    }

    private func open(_ row: String, in app: XCUIApplication) {
        let settings = app.buttons["settings-button"].firstMatch
        XCTAssertTrue(settings.waitForExistence(timeout: 20))
        settings.tap()
        // Wait for the sheet, not for the row: a row below the fold does not exist until it is scrolled to, and waiting for it took the whole timeout.
        XCTAssertTrue(app.navigationBars["Settings"].waitForExistence(timeout: 10))
        let b = app.buttons[row].firstMatch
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
        for _ in 0..<6 {
            if remove.isHittable { break }
            app.swipeDown(velocity: .slow)
        }
        XCTAssertTrue(remove.isHittable)
        XCTAssertTrue(app.buttons["Remove Example iPhone"].exists, "the list was read again")
        remove.tap()
        XCTAssertTrue(app.buttons["Remove passkey"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Remove passkey"].firstMatch.tap()
        XCTAssertTrue(words("Removed “Example laptop”", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(remove.waitForNonExistence(timeout: 10))
    }

    func testAPasskeyIsRenamed() {
        let app = launch()
        open("Passkeys", in: app)
        let rename = app.buttons["Rename Example laptop"]
        XCTAssertTrue(rename.waitForExistence(timeout: 10))
        rename.tap()
        let name = app.alerts.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 20) + "Work laptop")
        let typed = expectation(for: NSPredicate(format: "value == 'Work laptop'"), evaluatedWith: name)
        XCTAssertEqual(XCTWaiter.wait(for: [typed], timeout: 10), .completed, "the name is typed")
        // On a new simulator the keyboard hides and comes back just after the typing; the dialog moves with it and a tap can miss Save.
        let dialog = app.alerts.firstMatch
        for _ in 0..<3 where dialog.exists {
            dialog.buttons["Save"].tap()
            if dialog.waitForNonExistence(timeout: 3) { break }
        }
        XCTAssertFalse(dialog.exists, "Save closes the dialog")
        XCTAssertTrue(app.buttons["Rename Work laptop"].waitForExistence(timeout: 10), "the list was read again")
        XCTAssertFalse(app.buttons["Remove Example laptop"].exists)
    }

    func testRivianIsDisconnectedAfterAConfirmation() { disconnect(launch()) }

    func testADisconnectWhoseAnswerIsLostStillSaysSo() { disconnect(launch(["RIVOLT_UITEST_STEPUP": "noanswer"])) }

    private func disconnect(_ app: XCUIApplication) {
        open("Rivian account", in: app)
        let disconnect = app.buttons["rivian.disconnect"]
        XCTAssertTrue(app.textFields["rivian.email"].waitForExistence(timeout: 10))
        reach(disconnect, in: app)
        disconnect.tap()
        let yes = app.buttons["Yes, disconnect Rivian"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 5))
        yes.tap()
        XCTAssertTrue(words("Rivian is disconnected.", in: app).waitForExistence(timeout: 15))
        XCTAssertFalse(disconnect.exists, "nothing left to disconnect")
        XCTAssertTrue(app.buttons["rivian.sign-in"].exists, "it can be connected again from here")
    }

    func testRecapsAndTheOutsideTemperatureAreSwitched() {
        let app = launch()
        open("Recaps and emails", in: app)
        func flip(_ name: String, to value: String) {
            let s = app.switches[name].firstMatch
            XCTAssertTrue(s.waitForExistence(timeout: 10), name)
            s.switches.firstMatch.exists ? s.switches.firstMatch.tap() : s.tap()
            XCTAssertEqual(XCTWaiter.wait(for: [expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: s)], timeout: 10), .completed, name)
        }
        flip("Weekly recap by email", to: "1")
        flip("Trip recap", to: "1")
        flip("Welcome and setup reminder emails", to: "0")
        XCTAssertEqual(app.switches["Weekly recap by email"].firstMatch.value as? String, "1", "each keeps its own")
        app.navigationBars.buttons.firstMatch.tap()
        reach(app.buttons["Outside temperature"].firstMatch, in: app, up: true)
        app.buttons["Outside temperature"].firstMatch.tap()
        flip("Show outside temperature", to: "1")
    }

    func testRivianReceiptsAreTurnedOnAndOff() { receipts(launch(), again: false) }

    func testReceiptsThatMayNotBeDeletedCanBeDeletedAgain() { receipts(launch(["RIVOLT_UITEST_STEPUP": "noanswer"]), again: true) }

    private func receipts(_ app: XCUIApplication, again: Bool) {
        open("Rivian charging receipts", in: app)
        let on = app.buttons["receipts.on"], off = app.buttons["receipts.off"]
        XCTAssertTrue(on.waitForExistence(timeout: 10))
        on.tap()
        XCTAssertTrue(off.waitForExistence(timeout: 10))
        off.tap()
        let yes = app.buttons["Turn off and delete receipts"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 5))
        yes.tap()
        if again {
            let deleteAgain = app.buttons["receipts.delete-again"]
            XCTAssertTrue(deleteAgain.waitForExistence(timeout: 15))
            XCTAssertTrue(words("may not be deleted", in: app).exists)
            deleteAgain.tap()
            XCTAssertTrue(yes.waitForExistence(timeout: 5))
            yes.tap()
        }
        XCTAssertTrue(words("The stored receipts are deleted.", in: app).waitForExistence(timeout: 15))
        XCTAssertTrue(on.exists)
    }

    func testTheR2MonthIsSavedAndDeleted() {
        let app = launch()
        open("R2 delivery reminder", in: app)
        let save = app.buttons["Remind me that month"]
        XCTAssertTrue(save.waitForExistence(timeout: 10))
        save.tap()
        XCTAssertTrue(words("We'll send one email in ", in: app).waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["Save month"].isEnabled, "that month is the one kept")
        app.buttons["Delete the month"].tap()
        XCTAssertTrue(words("Reminder removed.", in: app).waitForExistence(timeout: 10))
        XCTAssertTrue(save.exists)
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
