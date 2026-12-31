import XCTest

/// A merged round trip opened from Activity (fixtures: three real legs and a zero-distance stub the row leaves out): it reads "Round trip, 3 legs",
/// and the detail lists every leg with how long the truck sat between them.
final class RoundTripUITests: XCTestCase {
    func testTheRoundTripListsEveryLegWithItsStops() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-round-trip"]
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Drive,' AND label CONTAINS 'Round trip'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20), "the round trip is listed")
        XCTAssertTrue(row.label.contains("3 legs"), "three drives, the stub not counted: \(row.label)")
        row.tap()
        XCTAssertTrue(app.staticTexts["Round trip"].firstMatch.waitForExistence(timeout: 20), "it opens as a round trip")
        let toggle = app.buttons["legs-toggle"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 20), "the legs are one row until opened")
        XCTAssertTrue(toggle.label.contains("3 legs, parked 13 minutes, 19 minutes"), "the row says the stops: \(toggle.label)")
        // The open choice is kept on the device, so a leftover from an earlier run is closed first.
        if (toggle.value as? String) == "Legs shown" { toggle.tap() }
        XCTAssertFalse(app.staticTexts["Leg 1"].firstMatch.exists, "collapsed until tapped")
        toggle.tap()
        for n in 1...3 {
            // Wait on the text the row shows. The leg-N identifier is not an "other" element (each poll of a missing element dumps the whole
            // hierarchy, and three legs cost 20 s each before the fallback passed), so the wait is on what is there.
            XCTAssertTrue(app.staticTexts["Leg \(n)"].firstMatch.waitForExistence(timeout: 20), "leg \(n) is listed")
        }
        XCTAssertFalse(app.staticTexts["Leg 4"].firstMatch.exists, "the stub is not a leg")
        XCTAssertTrue(app.staticTexts["Parked 13 min"].firstMatch.exists, "the first stop")
        XCTAssertTrue(app.staticTexts["Parked 19 min"].firstMatch.exists, "the second stop")
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "round-trip-detail"
        shot.lifetime = .keepAlways
        add(shot)
        app.swipeUp()
        let legs = XCTAttachment(screenshot: app.screenshot())
        legs.name = "round-trip-legs"
        legs.lifetime = .keepAlways
        add(legs)
    }

    /// The drive's timeline has the charge curve's touch (`chartScrub`): a swipe up that starts on it is the page's.
    func testASwipeThatStartsOnTheTimelineScrollsThePage() {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchArguments += ["-uitest-round-trip"]
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20))
        tab.tap()
        let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Drive,' AND label CONTAINS 'Round trip'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        row.tap()
        let timeline = app.descendants(matching: .any)["Drive timeline: speed, power and battery"].firstMatch
        XCTAssertTrue(timeline.waitForExistence(timeout: 20), "the timeline is drawn")
        // Only as far as the timeline's top being well up: it ends the page, so further down there is nothing left to scroll.
        for _ in 0..<20 {
            if timeline.isHittable && timeline.frame.minY < app.frame.height * 0.6 { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.7))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.55)), withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTAssertTrue(timeline.isHittable)
        // Let the page come to rest: a touch on a page that is still coasting is the page's, whatever lies under it.
        Thread.sleep(forTimeInterval: 4)
        let before = timeline.frame.minY
        let from = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2))
        from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: -250)), withVelocity: .default, thenHoldForDuration: 0.2)
        let shot = XCTAttachment(screenshot: app.screenshot()); shot.name = "after-swipe"; shot.lifetime = .keepAlways; add(shot)
        XCTAssertLessThan(timeline.frame.minY, before - 100, "the page moved with the finger")
    }
}
