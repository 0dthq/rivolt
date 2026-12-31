import XCTest

/// A new account's first minutes in the app (owner, Dec 11, for 1.5.22): the Terms are accepted in the app, with no trip to the browser, and the
/// next screen is the guided connect step with the reassurance and the demo truck. Every call is answered from fixtures (Rivolt/App/UITestFixtures.swift,
/// RIVOLT_UITEST_TERMS and RIVOLT_UITEST_NO_TRUCK=unlinked).
final class TermsAndConnectUITests: XCTestCase {
    private func launch(terms: String?, noTruck: String = "unlinked") -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment["RIVOLT_UITEST_NO_TRUCK"] = noTruck
        if let terms { app.launchEnvironment["RIVOLT_UITEST_TERMS"] = terms }
        app.launch()
        return app
    }

    private func text(_ s: String, in app: XCUIApplication) -> XCUIElement { app.staticTexts[s].firstMatch }

    func testANewAccountAcceptsInTheAppAndLandsOnTheGuidedConnectStep() {
        let app = launch(terms: "new")
        XCTAssertTrue(text("One more step", in: app).waitForExistence(timeout: 20))
        XCTAssertFalse(app.links["Open Rivolt on the web"].exists, "no trip to the browser to accept")
        let cont = app.buttons["terms.continue"]
        XCTAssertTrue(cont.exists)
        XCTAssertFalse(cont.isEnabled, "Continue waits for the box")
        app.switches["terms.agree"].firstMatch.tap()
        XCTAssertTrue(cont.isEnabled)
        cont.tap()
        XCTAssertTrue(text("Connect your Rivian", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(app.otherElements["connect.reassurance"].exists || text("The app only reads.", in: app).exists)
        XCTAssertTrue(app.buttons["connect.open"].exists, "the Rivian sign-in is one tap away")
        XCTAssertTrue(app.buttons["Try the demo truck first"].exists)
    }

    func testAnAccountOwingNewerTermsSeesTheUpdatedWords() {
        let app = launch(terms: "updated")
        XCTAssertTrue(text("We updated our terms", in: app).waitForExistence(timeout: 20))
        XCTAssertTrue(text("Terms updated 2026-10-23", in: app).exists)
        XCTAssertTrue(app.buttons["terms.read.terms"].exists)
        XCTAssertTrue(app.buttons["terms.read.privacy"].exists)
    }

    func testTheDemoTruckFirstOpensTheDemo() {
        let app = launch(terms: nil)
        let demo = app.buttons["Try the demo truck first"]
        XCTAssertTrue(demo.waitForExistence(timeout: 20))
        demo.tap()
        let pill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Demo.")).firstMatch
        XCTAssertTrue(pill.waitForExistence(timeout: 20), "the demo's DEMO pill shows")
        XCTAssertFalse(text("Connect your Rivian", in: app).exists, "the demo replaced the connect step")
        let account = app.buttons["Account"].firstMatch
        XCTAssertTrue(account.exists && account.isHittable, "the account's circle opens the menu in the demo too")
    }

    private func type(_ s: String, into field: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(field.waitForExistence(timeout: 10), file: file, line: line)
        field.tap()
        field.typeText(s)
    }

    /// Connect, a mistyped password, Rivian's code, and the truck: all in the app.
    func testARivianIsConnectedInTheApp() {
        let app = launch(terms: nil)
        XCTAssertTrue(app.buttons["connect.open"].waitForExistence(timeout: 20))
        app.buttons["connect.open"].tap()
        type("sample@example.com", into: app.textFields["rivian.email"])
        XCTAssertEqual(app.textFields["rivian.email"].label, "Rivian email", "VoiceOver names the field once it is filled in too")
        let password = app.secureTextFields["rivian.password"], signIn = app.buttons["rivian.sign-in"]
        XCTAssertEqual(password.label, "Rivian password")
        type("typo", into: password)
        signIn.tap()
        XCTAssertTrue(app.staticTexts["rivian.problem"].waitForExistence(timeout: 10), "Rivian refused it")
        XCTAssertFalse(signIn.isEnabled, "the password field is empty again")
        type("sample", into: password)
        signIn.tap()
        type("000000", into: app.textFields["rivian.code"])
        app.buttons["rivian.send-code"].tap()
        XCTAssertTrue(app.staticTexts["rivian.problem"].waitForExistence(timeout: 10), "a wrong code")
        type(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 6) + "123456", into: app.textFields["rivian.code"])
        app.buttons["rivian.send-code"].tap()
        XCTAssertTrue(text("1 vehicle found.", in: app).waitForExistence(timeout: 10))
        XCTAssertEqual(app.state, .runningForeground, "never left the app")
        app.buttons["rivian.done"].tap()
        XCTAssertTrue(app.buttons["Money"].firstMatch.waitForExistence(timeout: 20), "on to the app with the truck")
    }

    /// Another Rivian account from Settings: confirmed first, then connected.
    func testAnotherRivianAccountIsConfirmedFirst() {
        let app = launch(terms: nil, noTruck: "none")
        XCTAssertTrue(app.buttons["connect.open"].waitForExistence(timeout: 20))
        app.buttons["connect.open"].tap()
        type("other@example.com", into: app.textFields["rivian.email"])
        type("sample", into: app.secureTextFields["rivian.password"])
        app.buttons["rivian.sign-in"].tap()
        XCTAssertTrue(text("Connected", in: app).waitForExistence(timeout: 15))
        XCTAssertTrue(text("other@example.com", in: app).exists)
    }
}
