import XCTest

/// Every long page with a two-column grid in it: down to the end and back up with slow drags, twice. The page must come back to its top in about as
/// many drags as it took to go down, with every card where it was. A charge's page once jumped back down each time its figures came into view, so
/// its top could not be reached, and a card covered the grid's last line. `UITEST_TEXT_SIZE` runs the same at another text size.
final class ScrollBackUITests: XCTestCase {
    private func launch(_ arguments: [String] = [], _ environment: [String: String] = [:]) -> XCUIApplication {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launchEnvironment.merge(environment) { $1 }
        app.launchArguments += ["-rivolt.review.days", "()"] + arguments
        if let size = ProcessInfo.processInfo.environment["UITEST_TEXT_SIZE"] { app.launchArguments += ["-UIPreferredContentSizeCategoryName", size] }
        app.launch()
        return app
    }

    /// What is on screen between the bars: each label shown once, with its frame.
    private func visible(_ app: XCUIApplication) throws -> [String: CGRect] {
        var seen: [String: CGRect] = [:], twice: Set<String> = []
        let height = app.frame.height
        func walk(_ s: XCUIElementSnapshot) {
            if s.elementType == .staticText || s.elementType == .other, !s.label.isEmpty, s.frame.minY > height * 0.22, s.frame.maxY < height * 0.88 {
                // Times and live figures move on while the test runs, so only the words count.
                let key = "\(s.elementType.rawValue) " + s.label.replacingOccurrences(of: "[0-9]+", with: "#", options: .regularExpression)
                if seen.updateValue(s.frame, forKey: key) != nil { twice.insert(key) }
            }
            s.children.forEach(walk)
        }
        walk(try app.snapshot())
        return seen.filter { !twice.contains($0.key) }
    }

    private func same(_ a: [String: CGRect], _ b: [String: CGRect]) -> Bool {
        let both = a.filter { label, was in
            guard let now = b[label] else { return false }
            return abs(now.minY - was.minY) < 4 && abs(now.height - was.height) < 4
        }
        return !a.isEmpty && both.count * 10 >= a.count * 7
    }

    /// In the empty margin on the left: on the right the finger can take hold of the scroll bar, which moves the page the other way.
    private func drag(_ app: XCUIApplication, up: Bool) {
        let low = app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.80)), high = app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.35))
        (up ? low : high).press(forDuration: 0.05, thenDragTo: up ? high : low, withVelocity: .default, thenHoldForDuration: 0.15)
    }

    private func downAndBackTwice(_ app: XCUIApplication, _ name: String) throws {
        sleep(4)  // the cards' own reads
        let top = try visible(app)
        XCTAssertGreaterThanOrEqual(top.count, 3, "\(name): the page shows")
        shot(app, "\(name)-before")
        for round in 1...2 {
            var down = 0, last = top
            while down < 40 {
                drag(app, up: true); down += 1
                let now = try visible(app)
                if same(last, now) { break }
                last = now
            }
            XCTAssertGreaterThan(down, 1, "\(name): the page is long enough to scroll")
            var back = false
            for _ in 0..<(down + 3) {
                drag(app, up: false)
                if same(top, try visible(app)) { back = true; break }
            }
            if !back { sleep(1); back = same(top, try visible(app)) }
            shot(app, "\(name)-back-\(round)")
            let now = try visible(app)
            XCTAssertEqual(top.keys.filter { now[$0] == nil }.sorted(), [], "\(name), round \(round): everything that was at the top is there again")
            XCTAssertTrue(back, "\(name), round \(round): the top is back as it was after \(down) drags down and \(down + 3) up")
        }
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    private func openRow(_ app: XCUIApplication, _ format: String) {
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()
        let row = app.buttons.matching(NSPredicate(format: format)).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 20))
        for _ in 0..<20 where !row.isHittable || row.frame.midY > app.frame.height * 0.84 { drag(app, up: true) }
        row.tap()
    }

    func testACharge() throws {
        let app = launch()
        openRow(app, "label BEGINSWITH 'Charge,' AND label CONTAINS 'Fast charger'")
        XCTAssertTrue(app.staticTexts["Fast charge"].firstMatch.waitForExistence(timeout: 20))
        try downAndBackTwice(app, "charge")
    }

    func testADrive() throws {
        let app = launch()
        openRow(app, "label BEGINSWITH 'Drive,'")
        XCTAssertTrue(app.buttons["all drives"].firstMatch.waitForExistence(timeout: 20))
        try downAndBackTwice(app, "drive")
    }

    func testTheTruckWithItsTires() throws {
        let app = launch(["-uitest-now-v2"])
        let tab = app.buttons["Truck"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 30)); tab.tap()
        XCTAssertTrue(app.staticTexts["Tires"].firstMatch.waitForExistence(timeout: 20), "the tires card is there")
        try downAndBackTwice(app, "truck")
    }

    func testNowWhileCharging() throws {
        let app = launch(["-uitest-now-v2", "-uitest-charging"], ["RIVOLT_UITEST_CHARGE_CASE": "ac"])
        XCTAssertTrue(app.descendants(matching: .any)["now-slot-figures"].firstMatch.waitForExistence(timeout: 30))
        try downAndBackTwice(app, "now-charging")
    }

    func testNowWhileDriving() throws {
        let app = launch(["-uitest-now-v2", "-uitest-driving"])
        XCTAssertTrue(app.descendants(matching: .any)["now-slot-figures"].firstMatch.waitForExistence(timeout: 30))
        try downAndBackTwice(app, "now-driving")
    }

    func testNowParked() throws {
        let app = launch(["-uitest-now-v2", "-uitest-parked"])
        XCTAssertTrue(app.descendants(matching: .any)["now-slot-parked"].firstMatch.waitForExistence(timeout: 30))
        try downAndBackTwice(app, "now-parked")
    }

    /// Pulling to refresh reads everything again; what was on the card stays while it does and after. iOS can cancel the pull's own task halfway, and the
    /// reads that were cut off once counted as "nothing there": the full-charge line went, and after a few pulls a drive's figures.
    func testAPullKeepsWhatIsOnTheParkedCard() {
        let app = launch(["-uitest-now-v2", "-uitest-parked"])
        let line = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Full charge today'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 30))
        pullThreeTimes(app) { XCTAssertTrue(line.exists, "pull \($0): the full-charge line is still there") }
    }

    func testAPullKeepsTheDrivesFigures() {
        let app = launch(["-uitest-now-v2", "-uitest-driving"])
        let figures = app.descendants(matching: .any)["now-slot-figures"].firstMatch
        XCTAssertTrue(figures.waitForExistence(timeout: 30))
        pullThreeTimes(app) { XCTAssertTrue(figures.exists, "pull \($0): the drive's figures are still there") }
    }

    private func pullThreeTimes(_ app: XCUIApplication, _ check: (Int) -> Void) {
        sleep(3)
        for pull in 1...3 {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.30))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.80)))
            sleep(2)
            shot(app, "pull-\(pull)")
            check(pull)
        }
    }
}
