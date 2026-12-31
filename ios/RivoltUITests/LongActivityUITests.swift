import XCTest

/// Activity builds its rows as they are scrolled to. With 2,000 of them: it opens, scrolls, opens a drive, comes back to
/// the same place, and the filter still works.
final class LongActivityUITests: XCTestCase {
    /// A directory holding an "activity" answer of 1,000 drives and 1,000 charges, one of each a day, each with its own figure.
    private func longActivity() throws -> URL {
        let day = ISO8601DateFormatter()
        let now = Date()
        var drives: [[String: Any]] = [], charges: [[String: Any]] = []
        for i in 0..<1000 {
            let at = now.addingTimeInterval(-Double(i + 1) * 86_400)
            let end = day.string(from: at.addingTimeInterval(3_600))
            drives.append(["id": "drv-\(i)", "vehicle_id": "veh-fixture", "started_at": day.string(from: at), "ended_at": end, "distance_mi": 10 + Double(i) / 10,
                           "energy_used_kwh": 6.9, "start_soc_pct": 85, "end_soc_pct": 80, "avg_speed_mph": 31.2, "max_speed_mph": 58,
                           "estimated_cost": 0.9, "estimated_currency": "USD", "estimated_price_per_kwh": 0.13])
            charges.append(["id": "chg-\(i)", "vehicle_id": "veh-fixture", "started_at": day.string(from: at.addingTimeInterval(-7_200)), "ended_at": day.string(from: at.addingTimeInterval(-3_600)),
                            "energy_added_kwh": 5 + Double(i) / 10, "start_soc_pct": 60, "end_soc_pct": 72, "max_power_kw": 7.2, "cost": 0, "currency": "USD",
                            "cost_source_effective": "unknown", "estimated_cost": 0, "estimated_currency": "", "kind": "ac", "place": "home", "network": ""])
        }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("long-activity-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try JSONSerialization.data(withJSONObject: ["drives": drives, "charges": charges]).write(to: dir.appendingPathComponent("activity.json"))
        return dir
    }

    private func driveRows(_ app: XCUIApplication) -> XCUIElementQuery {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Drive, '"))
    }

    func testTwoThousandRowsScrollOpenAndComeBack() throws {
        let app = XCUIApplication()
        let here = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        app.launchEnvironment["RIVOLT_UITEST_FIXTURES"] = [try longActivity().path, here.appendingPathComponent("Fixtures").path,
                                                          here.deletingLastPathComponent().appendingPathComponent("RivoltTests/Fixtures").path].joined(separator: ":")
        app.launch()
        let tab = app.buttons["Activity"].firstMatch
        XCTAssertTrue(tab.waitForExistence(timeout: 20), "the Activity tab is there")
        tab.tap()
        XCTAssertTrue(driveRows(app).firstMatch.waitForExistence(timeout: 20), "the list opens")

        for _ in 0..<6 { app.swipeUp() }
        // A row well inside the screen, and where it is.
        let height = app.frame.height
        let row = try XCTUnwrap(driveRows(app).allElementsBoundByIndex.first { $0.frame.minY > height * 0.3 && $0.frame.maxY < height * 0.8 }, "a drive is on screen")
        let label = row.label, place = row.frame
        row.tap()
        let back = app.buttons["charge.back"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10), "the drive opens")
        back.tap()
        let again = app.buttons[label].firstMatch
        XCTAssertTrue(again.waitForExistence(timeout: 10), "the same drive is there after Back")
        XCTAssertEqual(again.frame.minY, place.minY, accuracy: 4, "at the same place")

        for _ in 0..<6 { app.swipeDown(velocity: .fast) }
        app.buttons["Charges"].firstMatch.tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Charge, '")).firstMatch.waitForExistence(timeout: 10), "the filter shows charges")
        XCTAssertFalse(driveRows(app).firstMatch.exists, "and no drives")
    }
}
