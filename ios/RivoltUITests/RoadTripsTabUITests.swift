import XCTest

/// Activity's Trips choice and the trips in its feed (design keys whole_trip and own_trips, answered from fixtures).
final class RoadTripsTabUITests: XCTestCase {
    private func launch(_ appearance: String, on: Bool = true, from: String = "2026-05-01", to: String = "2026-06-30") -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        // The period as the phone keeps it (a property list takes <hex> as data).
        let period = Data(#"{"kind":"custom","offset":0,"from":"\#(from)","to":"\#(to)"}"#.utf8).map { String(format: "%02x", $0) }.joined()
        app.launchArguments += ["-rivolt.appearance", appearance, "-rivolt.period", "<\(period)>"] + (on ? ["-uitest-whole-trip", "-uitest-own-trips"] : ["-uitest-now-v2"])
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        return app
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot())
        a.name = name
        a.lifetime = .keepAlways
        add(a)
    }

    private func trips(_ app: XCUIApplication) -> XCUIElementQuery { app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'road-trip-'")) }

    /// In the same place to within a point: the word that is picked is a little bolder, so a little wider.
    private func stays(_ e: XCUIElement, _ place: CGRect, _ why: String = "in the same place", line: UInt = #line) {
        XCTAssertEqual(e.frame.midX, place.midX, accuracy: 1, why, line: line)
        XCTAssertEqual(e.frame.midY, place.midY, accuracy: 1, why, line: line)
    }

    private func theChoice(_ appearance: String) {
        let app = launch(appearance)
        let row = app.buttons["road-trip-trip_drv_out_1"].firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "under All the trip is a line in the feed")
        XCTAssertFalse(app.buttons["new-road-trip"].exists, "and the frame above it is gone")
        shot(app, "activity-all-\(appearance)")

        let choices = ["All", "Drives", "Charges", "Trips"].map { app.buttons[$0].firstMatch }
        for c in choices { XCTAssertTrue(c.isHittable, c.debugDescription) }
        XCTAssertEqual(Set(choices.map { $0.frame.minY }).count, 1, "one row")
        XCTAssertLessThanOrEqual(choices[3].frame.maxX, app.frame.maxX - 16, "that fits")

        // Neither row moves under the finger: the choices are in the same place in All, Trips and Efficiency, the views in List and Efficiency.
        let place = choices[3].frame, views = app.buttons["View, Efficiency"].firstMatch, viewsPlace = views.frame
        XCTAssertLessThan(place.maxY, viewsPlace.minY, "the choices are above the views")
        choices[3].tap()
        XCTAssertTrue(app.buttons["new-road-trip"].firstMatch.waitForExistence(timeout: 20))
        stays(choices[3], place, "Trips is where it was tapped")
        choices[0].tap()
        XCTAssertTrue(views.waitForExistence(timeout: 10))
        stays(choices[3], place)
        views.tap()
        stays(views, viewsPlace, "and its button is where it was tapped")
        XCTAssertTrue(app.staticTexts["By outside temperature"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertEqual(choices.map(\.isSelected), [false, true, false, false], "Efficiency is drives only")
        stays(choices[3], place)
        shot(app, "activity-efficiency-\(appearance)")
        app.buttons["View, List"].firstMatch.tap()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertEqual(choices.map(\.isSelected), [true, false, false, false], "the choice made before is back")
        views.tap()
        choices[2].tap()
        XCTAssertTrue(app.buttons["View, List"].firstMatch.isSelected, "another choice leaves Efficiency for its list")
        XCTAssertEqual(choices.map(\.isSelected), [false, false, true, false])

        app.buttons["Drives"].firstMatch.tap()
        XCTAssertFalse(row.exists, "a trip isn't a drive")

        // From the map: the list of trips, and the map again after it.
        app.buttons["View, Map"].firstMatch.tap()
        choices[3].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        XCTAssertEqual(trips(app).count, 3, "every trip of the period")
        XCTAssertTrue(app.buttons["new-road-trip"].firstMatch.isHittable)
        XCTAssertFalse(app.buttons["View, Map"].exists, "a list only")
        shot(app, "activity-trips-\(appearance)")
        app.buttons["All"].firstMatch.tap()
        XCTAssertTrue(app.buttons["View, Map"].firstMatch.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["View, Map"].firstMatch.isSelected, "the earlier view is back")

        // A trip's page leads back to the list.
        choices[3].tap()
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let back = app.buttons["trip-back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 20))
        back.tap()
        XCTAssertTrue(app.buttons["new-road-trip"].firstMatch.waitForExistence(timeout: 20))
    }

    func testRoadTripsAreAChoiceAndALineInTheFeed() { theChoice("dark") }
    func testRoadTripsAreAChoiceAndALineInTheFeedInLight() { theChoice("light") }

    func testAPeriodWithoutATripSaysSo() {
        for appearance in ["dark", "light"] {
            let app = launch(appearance, from: "2026-08-01", to: "2026-08-31")
            let choice = app.buttons["Trips"].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 20))
            choice.tap()
            let none = app.staticTexts["road-trips-none"].firstMatch
            XCTAssertTrue(none.waitForExistence(timeout: 20))
            XCTAssertTrue(none.label.hasPrefix("No trips from"), none.label)
            XCTAssertTrue(app.buttons["new-road-trip"].firstMatch.isHittable)
            shot(app, "activity-none-\(appearance)")
            app.terminate()
        }
    }

    func testWhereRoadTripsAreOffThereAreThreeChoices() {
        let app = launch("dark", on: false)
        XCTAssertTrue(app.buttons["Charges"].firstMatch.waitForExistence(timeout: 20))
        XCTAssertFalse(app.buttons["Trips"].exists)
        XCTAssertEqual(trips(app).count, 0)
    }
}
