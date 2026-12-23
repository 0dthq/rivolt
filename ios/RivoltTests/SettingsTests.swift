import XCTest
@testable import Rivolt

final class SettingsTests: XCTestCase {
    private func shape(_ offered: Bool) -> [[String]] {
        SettingsLogic.groups(notificationsOffered: offered).map { [$0.title] + $0.rows.map(\.title) }
    }

    func testTheSectionsAndRowsAreTheWebsSettingsInOrder() {
        XCTAssertEqual(shape(true), [
            ["Account", "Rivian account", "Connection details", "Sign out"],
            ["Security", "Signed-in devices", "Passkeys"],
            ["Vehicle", "Vehicle profile", "Lease", "Home location", "Units"],
            ["Charging", "Charging rates", "Off-peak schedule", "Charging networks", "Trip planner"],
            ["Notifications", "Notifications"],
            ["App", "Appearance"],
            ["Data", "Export your data", "Delete older history", "Delete account"],
            ["About", "Privacy policy", "Terms", "Support", "Acknowledgements"],
        ])
    }

    func testNotificationsIsLeftOutWhereTheServerCannotPush() {
        let titles = SettingsLogic.groups(notificationsOffered: false).map(\.title)
        XCTAssertEqual(titles, ["Account", "Security", "Vehicle", "Charging", "App", "Data", "About"])
    }

    func testTheMonthlyStatementIsListedOnlyWhereTheServerOffersIt() {
        func rows(_ push: Bool, _ statement: Bool) -> [SettingsLogic.Row]? {
            SettingsLogic.groups(notificationsOffered: push, statementOffered: statement).first { $0.title == "Notifications" }?.rows
        }
        XCTAssertEqual(rows(true, true), [.notifications, .statement])
        XCTAssertEqual(rows(false, true), [.statement])
        XCTAssertEqual(rows(true, false), [.notifications])
        XCTAssertNil(rows(false, false))
    }

    func testARealAccountHasTheRecapsTheR2MonthAndTheOutsideTemperature() {
        func rows(_ title: String, _ account: Bool) -> [SettingsLogic.Row]? {
            SettingsLogic.groups(notificationsOffered: true, statementOffered: true, accountOffered: account).first { $0.title == title }?.rows
        }
        XCTAssertEqual(rows("Notifications", true), [.notifications, .recaps, .statement, .r2Month])
        XCTAssertEqual(rows("Notifications", false), [.notifications, .statement], "the demo has no mail")
        XCTAssertEqual(rows("Vehicle", true)?.last, .outsideTemperature)
        XCTAssertEqual(rows("Vehicle", false)?.last, .units)
    }

    func testWithTheThemeSwitchAppearanceLeavesTheListForTheTopPicker() {
        let on = SettingsLogic.groups(notificationsOffered: true, themeSwitch: true).map(\.title)
        XCTAssertEqual(on, ["Account", "Security", "Vehicle", "Charging", "Notifications", "Data", "About"])
        let off = SettingsLogic.groups(notificationsOffered: true, themeSwitch: false).map(\.title)
        XCTAssertEqual(off, ["Account", "Security", "Vehicle", "Charging", "Notifications", "App", "Data", "About"])
    }

    func testDeleteAccountIsTheLastRowOfData() {
        XCTAssertEqual(SettingsLogic.groups(notificationsOffered: true).first { $0.title == "Data" }?.rows.last, .deleteAccount)
    }

    func testTheVersionLineNamesTheVersionAndTheBuild() {
        let line = SettingsLogic.versionLine()
        XCTAssertTrue(line.hasPrefix("Version "), line)
        XCTAssertTrue(line.contains("("), line)
    }

    func testEveryRowHasAnIconAndATitleOfItsOwn() {
        let rows = SettingsLogic.groups(notificationsOffered: true, planOffered: true, primaryVehicleOffered: true, noticesOffered: true, statementOffered: true,
                                        accountOffered: true, receiptsOffered: true).flatMap(\.rows)
        XCTAssertEqual(Set(rows.map(\.title)).count, rows.count)
        XCTAssertTrue(rows.allSatisfy { !$0.symbol.isEmpty })
    }
}

extension SettingsTests {
    func testSupportOpensTheWebsSupportPage() {
        let rows = SettingsLogic.groups(notificationsOffered: true).first { $0.title == "About" }?.rows
        XCTAssertEqual(rows, [.privacy, .terms, .support, .acknowledgements])
        XCTAssertEqual(SettingsLogic.Row.support.title, "Support")
        XCTAssertFalse(SettingsLogic.Row.support.symbol.isEmpty)
    }
}
