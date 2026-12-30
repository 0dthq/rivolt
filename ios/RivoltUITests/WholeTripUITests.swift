import XCTest

/// Road trips in Activity (design key whole_trip, answered from fixtures): the list, the whole-trip page with its map, totals, days and plan, a rename,
/// and a charge opened from it and back.
final class WholeTripUITests: XCTestCase {
    private func launch(_ appearance: String) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-whole-trip", "-rivolt.appearance", appearance,
                                // The made-up trips' months, as the phone keeps a period.
                                "-rivolt.period", "<\(Data(#"{"kind":"custom","offset":0,"from":"2026-05-01","to":"2026-06-30"}"#.utf8).map { String(format: "%02x", $0) }.joined())>"]
        app.launch()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func openTrip(_ app: XCUIApplication) {
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        let row = app.buttons["road-trip-trip_drv_out_1"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the trip is listed")
        XCTAssertTrue(row.label.contains("830 km"), row.label)
        shot(app, "road-trips-list")
        row.tap()
        XCTAssertTrue(app.descendants(matching: .any)["trip-totals"].firstMatch.waitForExistence(timeout: 20), "the trip's page opens")
    }

    func testARoadTripOpensItsWholePageAndTakesAName() {
        let app = launch("dark")
        openTrip(app)
        let rename = app.buttons["trip-rename"].firstMatch
        XCTAssertTrue(rename.waitForExistence(timeout: 10))
        shot(app, "whole-trip-dark")
        rename.tap()
        let field = app.textFields["trip-name-field"].firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        field.tap()
        field.typeText("North loop")
        app.buttons["Save"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["North loop"].firstMatch.waitForExistence(timeout: 20), "the title is the name the server kept")
        XCTAssertTrue(app.staticTexts["trip-subtitle"].firstMatch.label.hasSuffix(", 4 days"), "the dates move under it")

        let plan = app.staticTexts["Plan: North for the weekend"].firstMatch
        for _ in 0..<8 { if plan.exists && plan.isHittable { break }; app.swipeUp(velocity: .slow) }
        XCTAssertTrue(plan.isHittable, "the saved plan is beside the day it covers")
        let charge = app.buttons.matching(NSPredicate(format: "label CONTAINS 'Fast charge, 31% to 80%'")).firstMatch
        XCTAssertTrue(charge.exists, "the charge that worked is a row")
        // Clear of the header too: its actions take a tap a little below their words.
        let header = app.buttons["trip-share"].firstMatch.frame.maxY
        for _ in 0..<4 { if charge.isHittable && charge.frame.minY > header { break }; app.swipeDown(velocity: .slow) }
        charge.tap()
        let back = app.buttons["charge.back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 20), "it opens the charge")
        XCTAssertEqual(back.label, "trip")
        back.tap()
        XCTAssertTrue(app.staticTexts["North loop"].firstMatch.waitForExistence(timeout: 20), "back on the trip, still named")
    }

    func testTheWholePageInLight() {
        let app = launch("light")
        openTrip(app)
        assertRendered(app, dark: false)
        shot(app, "whole-trip-light")
        let trouble = app.staticTexts["At least 2 plug-ins failed"].firstMatch
        for i in 0..<10 { if trouble.exists && trouble.isHittable { break }; app.swipeUp(velocity: .slow); shot(app, "whole-trip-light-\(i + 1)") }
        XCTAssertTrue(trouble.isHittable, "the charging trouble is the last block")
    }

    func testAWholeTripIsSharedAsChosen() {
        let app = launch("light")
        openTrip(app)
        app.buttons["trip-share"].firstMatch.tap()
        let card = app.descendants(matching: .any)["trip-receipt-preview"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 20), "the image is on screen")
        func reads(_ format: String, _ word: String, _ why: String) {
            let p = NSPredicate(format: format, word)
            XCTAssertEqual(XCTWaiter().wait(for: [XCTNSPredicateExpectation(predicate: p, object: card)], timeout: 20), .completed, "\(why): \(card.label)")
        }
        // The choice is kept on the phone, so one left by an earlier run is put back to Private first.
        app.buttons["Private"].firstMatch.tap()
        reads("label CONTAINS %@", "DAY 1", "the image has the days")
        reads("NOT label CONTAINS %@", "area", "Private names no place")
        XCTAssertFalse(card.label.contains("Route"), card.label)
        XCTAssertTrue(app.staticTexts["share-says"].firstMatch.label.contains("No places and no map."))
        shot(app, "trip-share-private")

        app.buttons["Full details"].firstMatch.tap()
        reads("label CONTAINS %@", "Pine Hollow area to Lake Foo area", "Full details names the areas")
        reads("label CONTAINS %@", "Route map", "and has the map")
        shot(app, "trip-share-full")
        app.swipeUp()
        shot(app, "trip-share-full-image")
        app.swipeDown()
        app.buttons["Private"].firstMatch.tap()
        reads("NOT label CONTAINS %@", "area", "back to Private, the places are gone from the image")
    }
}
