import SwiftUI
import XCTest
@testable import Rivolt

/// "All time" starts in 2020 and Activity can hold thousands of rows. Opening them must cost what one screen costs: these
/// count the work, so a slow machine cannot fail them.
@MainActor
final class LongRangeTests: XCTestCase {
    private let calendar = Calendar.current

    private func draw(_ view: some View) {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = UIHostingController(rootView: view)
        window.isHidden = false
        window.layoutIfNeeded()
        _ = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        window.isHidden = true
    }

    /// Was once for every bar of the miles chart (thousands), each reading the units setting for every day.
    func testAllTimeChartsWorkTheDaysOutAHandfulOfTimes() throws {
        let model = ChartsModel(points: try Fixture.decode(ChartPoints.self, "chart_points"), sleep: [])
        let allTime = PeriodMonth.allTime(now: .now, calendar: calendar)
        XCTAssertGreaterThan(allTime.days(now: .now, calendar: calendar).count, 2000)
        ChartMath.milesPerDayRuns = 0
        DisplayUnits.distanceReads = 0
        draw(ChartsSection(model: model, month: allTime, calendar: calendar))
        XCTAssertGreaterThan(ChartMath.milesPerDayRuns, 0, "the chart was not drawn")
        XCTAssertLessThan(ChartMath.milesPerDayRuns, 10)
        XCTAssertLessThan(DisplayUnits.distanceReads, 200)
    }
}
