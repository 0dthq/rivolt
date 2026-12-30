import XCTest

/// Own road trips (design keys whole_trip and own_trips, answered from fixtures): making one from ticked drives and charges, changing it, deleting it,
/// and nothing of it where the server has the key off.
final class OwnTripsUITests: XCTestCase {
    private func launch(_ appearance: String, own: Bool = true) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-whole-trip", "-rivolt.appearance", appearance,
                                // The made-up trips' months, as the phone keeps a period.
                                "-rivolt.period", "<\(Data(#"{"kind":"custom","offset":0,"from":"2026-05-01","to":"2026-06-30"}"#.utf8).map { String(format: "%02x", $0) }.joined())>"] + (own ? ["-uitest-own-trips"] : [])
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        let trips = app.buttons["Trips"].firstMatch
        XCTAssertTrue(trips.waitForExistence(timeout: 20), "Trips is a choice")
        trips.tap()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func tick(_ app: XCUIApplication, _ start: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@ AND value CONTAINS 'ticked'", start)).firstMatch
    }

    private func reach(_ app: XCUIApplication, _ e: XCUIElement) {
        let bar = app.buttons["trip-save"].firstMatch
        var swipes = 0
        while swipes < 8, !(e.exists && e.isHittable && e.frame.maxY < bar.frame.minY - 20) { app.swipeUp(velocity: .slow); swipes += 1 }
        XCTAssertTrue(e.isHittable, e.debugDescription)
    }

    private func makeChangeAndDelete(_ appearance: String) {
        let app = launch(appearance)
        let new = app.buttons["new-road-trip"].firstMatch
        XCTAssertTrue(new.waitForExistence(timeout: 20), "a trip can be made from the list")
        shot(app, "own-list-\(appearance)")
        new.tap()

        let save = app.buttons["trip-save"].firstMatch
        XCTAssertTrue(tick(app, "Everything on Mon, Jun 15").waitForExistence(timeout: 20), "the latest day is first")
        XCTAssertFalse(save.isEnabled, "nothing is ticked yet")
        shot(app, "own-new-\(appearance)")
        let title = app.textFields["trip-pick-title"].firstMatch
        title.tap()
        title.typeText("North loop\n")
        let last = tick(app, "Everything on Mon, Jun 15")
        reach(app, last)
        last.tap()
        XCTAssertEqual(last.value as? String, "ticked")
        XCTAssertTrue(save.isEnabled)
        let taken = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'In your trip Lake again'")).firstMatch
        reach(app, taken)
        XCTAssertFalse(taken.isEnabled, "what another trip has can't be ticked")
        let inn = tick(app, "Away charge, Lake Foo area")
        reach(app, inn)
        inn.tap()
        XCTAssertTrue(app.descendants(matching: .any)["trip-picked"].firstMatch.label.contains("2 drives, 2 charges"))
        shot(app, "own-ticked-\(appearance)")
        save.tap()

        let edit = app.buttons["trip-edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20), "the trip opens")
        XCTAssertEqual(app.staticTexts["trip-title"].firstMatch.label, "North loop")
        XCTAssertTrue(app.descendants(matching: .any)["trip-totals"].firstMatch.waitForExistence(timeout: 20))
        shot(app, "own-page-\(appearance)")

        edit.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertEqual(title.value as? String, "North loop")
        XCTAssertTrue(tick(app, "Everything on Fri, Jun 12").waitForExistence(timeout: 20))
        XCTAssertFalse(tick(app, "Everything on Wed, Jun 10").exists, "only the trip's own days")
        shot(app, "own-edit-\(appearance)")
        title.tap()
        title.typeText(" two\n")
        save.tap()
        let renamed = app.staticTexts.matching(NSPredicate(format: "identifier == 'trip-title' AND label == 'North loop two'")).firstMatch
        XCTAssertTrue(renamed.waitForExistence(timeout: 20), "the page shows the trip as saved")

        let delete = app.buttons["trip-delete"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 20))
        delete.tap()
        let yes = app.buttons.matching(NSPredicate(format: "label == 'Delete trip' AND identifier != 'trip-delete'")).firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 10), "it asks first")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'North loop two' AND label BEGINSWITH 'Delete'")).firstMatch.exists, "and names the trip")
        shot(app, "own-delete-\(appearance)")
        app.buttons["Keep it"].firstMatch.tap()
        XCTAssertTrue(renamed.exists, "Keep it keeps it")
        delete.tap()
        XCTAssertTrue(yes.waitForExistence(timeout: 10))
        yes.tap()
        XCTAssertTrue(app.buttons["road-trip-trip_drv_out_1"].firstMatch.waitForExistence(timeout: 20), "back on the list, with the trip Rivolt found")
        XCTAssertFalse(app.staticTexts["North loop two"].exists)
    }

    func testATripIsMadeChangedAndDeleted() { makeChangeAndDelete("dark") }
    func testATripIsMadeChangedAndDeletedInLight() { makeChangeAndDelete("light") }

    func testATripRivoltFoundBecomesTheirOwnOnItsPage() {
        let app = launch("dark")
        let row = app.buttons["road-trip-trip_drv_out_1"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let edit = app.buttons["trip-edit"].firstMatch
        XCTAssertTrue(edit.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["trip-delete"].exists, "a trip Rivolt found can't be deleted")
        edit.tap()
        XCTAssertTrue(tick(app, "Everything on Fri, Jun 12").waitForExistence(timeout: 20))
        shot(app, "own-edit-found")
        app.buttons["trip-save"].firstMatch.tap()
        XCTAssertTrue(app.buttons["trip-delete"].firstMatch.waitForExistence(timeout: 20), "the page shows their own version")
        app.buttons["trip-back"].firstMatch.tap()
        XCTAssertTrue(app.buttons["road-trip-own_00000000-0000-4000-8000-0000000000b1"].firstMatch.waitForExistence(timeout: 20), "and the list has it instead")
        XCTAssertFalse(row.exists)
    }

    func testNothingOfItShowsWhereTheServerHasItOff() {
        let app = launch("light", own: false)
        let row = app.buttons["road-trip-trip_drv_out_1"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["new-road-trip"].exists)
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["trip-totals"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["trip-edit"].exists)
    }
}
