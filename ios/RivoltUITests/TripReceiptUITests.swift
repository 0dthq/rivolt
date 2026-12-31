import XCTest

/// The Saved tab's Share opens the trip receipt (design-preview key trip_receipt, answered from fixtures): the card is made from the server's
/// receipt, it starts at Private, each choice shows on the card before it can be shared, and the last choice is kept on the phone.
final class TripReceiptUITests: XCTestCase {
    func testSavedTripSharesAReceipt() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-trip-receipt"]
        if let look = ProcessInfo.processInfo.environment["AX_APPEARANCE"] { app.launchArguments += ["-rivolt.appearance", look] }
        app.launch()
        let plan = app.buttons["Plan"].firstMatch
        XCTAssertTrue(plan.waitForExistence(timeout: 20), "the Plan tab is there")
        plan.tapTab()
        let share = app.buttons["Share Seattle to Spokane"].firstMatch
        XCTAssertTrue(share.waitForExistence(timeout: 20), "the saved trip has a Share button")
        share.tap()

        let card = app.descendants(matching: .any)["trip-receipt-preview"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 20), "the receipt is on screen")
        func reads(_ format: String, _ word: String, _ why: String) {
            let p = NSPredicate(format: format, word)
            XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: card)], timeout: 20), .completed, "\(why): \(card.label)")
        }
        // The choice is kept on the phone, so one left by an earlier run is put back to Private first.
        app.buttons["Private"].firstMatch.tap()
        XCTAssertTrue(app.buttons["Private"].firstMatch.becomesSelected())
        reads("label CONTAINS %@", "DRIVE", "the card reads from the server's receipt")
        reads("NOT label CONTAINS %@", "area", "Private names no place")
        XCTAssertFalse(card.label.contains("Leave") || card.label.contains("Route map") || card.label.contains("Seattle"), card.label)
        XCTAssertTrue(app.staticTexts["share-says"].firstMatch.label.contains("No places and no map."))
        XCTAssertTrue(app.buttons["share-image"].firstMatch.isEnabled, "the card is painted, so it can be shared")
        shot(app, "share-private")

        let places = app.switches["share-part-places"].firstMatch
        XCTAssertEqual(places.value as? String, "0")
        app.buttons["Full details"].firstMatch.tap()
        XCTAssertTrue(places.becomesValue("1"))
        reads("label CONTAINS %@", "Trinidad area", "Full details names the areas")
        reads("label CONTAINS %@", "Route map", "and has the map")
        reads("label CONTAINS %@", "Leave", "and says when the trip leaves")
        XCTAssertTrue(app.staticTexts["share-says"].firstMatch.label.hasPrefix("Shows your departure day and time,"), "which the sheet names first")
        XCTAssertTrue(card.label.contains("Seattle to Spokane"), "and the name the person gave it: \(card.label)")
        shot(app, "share-full")

        app.buttons["trip-receipt-close"].firstMatch.tap()
        // The sheet is gone before the Share button is tapped again (a tap during the dismissal is lost, and the old switch would be read).
        XCTAssertTrue(places.waitForNonExistence(timeout: 20), "the sheet is dismissed")
        XCTAssertTrue(share.waitForExistence(timeout: 10), "back on the Saved list")
        share.tap()
        XCTAssertTrue(places.waitForExistence(timeout: 20), "the choices are offered again on the second open")
        XCTAssertEqual(places.value as? String, "1", "the last choice is kept")
        app.buttons["Private"].firstMatch.tap()
        XCTAssertTrue(places.becomesValue("0"))
        reads("NOT label CONTAINS %@", "area", "back to Private, the places are gone from the image")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    /// A trip the server cannot make a receipt of (two days, or no route line) has no Share button, so the sheet is never a dead end.
    func testATripWithNoReceiptHasNoShare() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-trip-receipt"]
        if let look = ProcessInfo.processInfo.environment["AX_APPEARANCE"] { app.launchArguments += ["-rivolt.appearance", look] }
        app.launch()
        let plan = app.buttons["Plan"].firstMatch
        XCTAssertTrue(plan.waitForExistence(timeout: 20), "the Plan tab is there")
        plan.tapTab()
        XCTAssertTrue(app.buttons["Share Seattle to Spokane"].firstMatch.waitForExistence(timeout: 20), "a one-day trip with its line is offered Share")
        XCTAssertTrue(app.buttons["Two days to Spokane"].firstMatch.exists, "the two-day trip is on the list")
        XCTAssertTrue(app.buttons["Long way to Spokane"].firstMatch.exists, "the trip with no route line is on the list")
        XCTAssertFalse(app.buttons["Share Two days to Spokane"].firstMatch.exists, "no Share for a multi-day trip")
        XCTAssertFalse(app.buttons["Share Long way to Spokane"].firstMatch.exists, "no Share for a trip with no route line")
    }

    func testASavedTripIsDeletedAfterAsking() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launch()
        let plan = app.buttons["Plan"].firstMatch
        XCTAssertTrue(plan.waitForExistence(timeout: 20), "the Plan tab is there")
        plan.tapTab()
        let delete = app.buttons["Delete Two days to Spokane"].firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 20))
        for _ in 0..<8 { if delete.isHittable { break }; app.swipeUp(velocity: .slow) }
        delete.tap()
        let yes = app.buttons["Delete saved trip"].firstMatch
        XCTAssertTrue(yes.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Two days to Spokane"].firstMatch.exists, "nothing goes before the yes")
        yes.tap()
        XCTAssertTrue(app.buttons["Two days to Spokane"].firstMatch.waitForNonExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Seattle to Spokane"].firstMatch.exists)
    }
}
