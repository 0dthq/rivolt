import XCTest
@testable import Rivolt

/// The Live page's parked and charging words, the web's `LiveStill` and `LiveFacts` cases.
final class LiveStillTests: XCTestCase {
    private func state(_ extra: String = "") throws -> VehicleState {
        let json = """
        {"vehicle_id":"v1","battery_level_pct":76,"distance_to_empty":390,"tire_pressure_fl_bar":2.9,"tire_pressure_fr_bar":2.9,
        "tire_pressure_rl_bar":2.85,"tire_pressure_rr_bar":2.9,"cabin_temp_c":12,"pack_temp_avg_c":27,"pack_temp_min_c":24,"pack_temp_max_c":28,
        "charge_target_pct":80,"charger_status":"chrgr_sts_not_connected","twelve_volt_battery_health":"NORMAL_OPERATION","wiper_fluid_state":"normal",
        "odometer_km":20000,"ota_current_version":"2026.00.0","gear_guard_locked":"locked","power_state":"ready","altitude_m":240}
        """
        // What a test adds replaces the value above: a key written twice would keep the first.
        func object(_ text: String) throws -> [String: Any] { try XCTUnwrap(JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]) }
        let all = try object(json).merging(try object("{\(extra.dropFirst())}")) { $1 }
        return try JSON.decoder().decode(VehicleState.self, from: JSONSerialization.data(withJSONObject: all))
    }

    private let vehicle = Vehicle(id: "v1", vin: "TESTVIN000001", name: "Sample R1S", model: "R1S", modelYear: nil, imageUrl: nil, ota: nil, packKwh: 135)

    private let shut = #","locked":true,"doors_closed":true,"frunk_closed":true,"liftgate_closed":true,"closures_complete":true,"# +
        #""window_front_left_closed":"closed","window_front_right_closed":"closed","window_rear_left_closed":"closed","window_rear_right_closed":"closed""#

    func testAllShutOnlyWhenTheTruckReportedEverything() throws {
        XCTAssertEqual(LiveStillLogic.closureLine(try state(shut)), "All closed and locked")
        let part = try state(#","locked":true,"doors_closed":true,"frunk_closed":true,"liftgate_closed":true,"closures_unreported":["liftgate"]"#)
        XCTAssertNil(LiveStillLogic.closureLine(part))
        XCTAssertEqual(LiveStillLogic.knownShut(part, model: "R1S"), "Doors, frunk closed · Locked")
        XCTAssertNil(LiveStillLogic.knownShut(try state(), model: "R1S"))
    }

    func testOpenDoorsAreNamedOutlinedAndTheBoxSaysSo() throws {
        // Front right (bit 11), rear left (bit 12) and the frunk.
        let s = try state(#","locked":true,"doors_closed":false,"closures_open":6144,"frunk_closed":false"#)
        XCTAssertEqual(LiveStillLogic.problems(s, charging: false), ["Open: front right door, rear left door, frunk"])
        let marks = LiveStillLogic.openMarks(s, model: "R1S")
        XCTAssertEqual(marks.map(\.name), ["Front right door", "Rear left door", "Frunk"])
        for m in marks { XCTAssertNotNil(LiveStillLogic.r1s.parts[m.key], m.key) }
        // Three names do not fit one line of the picture: each row's names keep apart and stay on it.
        let names = LiveStillLogic.names(marks, shape: LiveStillLogic.r1s)
        XCTAssertEqual(Set(names.map(\.text)), ["Front right door", "Rear left door", "Frunk"])
        for n in names {
            let half = CGFloat(n.text.count) * LiveStillLogic.nameChar / 2
            XCTAssertGreaterThanOrEqual(n.at - half, LiveStillLogic.r1s.crop.minX, n.text)
            XCTAssertLessThanOrEqual(n.at + half, LiveStillLogic.r1s.crop.maxX, n.text)
        }
        for (a, b) in zip(names, names.dropFirst()) where a.row == b.row {
            XCTAssertGreaterThanOrEqual(b.at - a.at, CGFloat(a.text.count + b.text.count) * LiveStillLogic.nameChar / 2, "the names overlap")
        }
    }

    func testADoorAndAWindowOfOneRowShareOneName() throws {
        let same = try state(#","doors_closed":false,"closures_open":4096,"window_rear_left_closed":"open""#)
        XCTAssertEqual(LiveStillLogic.named(LiveStillLogic.openMarks(same, model: "R1S")).map(\.name), ["Rear left door, window"])
        let across = try state(#","doors_closed":false,"closures_open":4096,"window_rear_right_closed":"open""#)
        XCTAssertEqual(LiveStillLogic.named(LiveStillLogic.openMarks(across, model: "R1S")).map(\.name), ["Rear left door, rear right window"])
    }

    func testANameStandsOverItsPartAndAModelNotMeasuredHasNoOutline() throws {
        let marks = LiveStillLogic.openMarks(try state(#","frunk_closed":false"#), model: "R1S")
        let n = try XCTUnwrap(LiveStillLogic.names(marks, shape: LiveStillLogic.r1s).first)
        XCTAssertEqual(n.x, 228)
        XCTAssertEqual(n.top, 292)
        let other = try XCTUnwrap(LiveStillLogic.names(marks, shape: LiveStillLogic.shape("R2")).first)
        XCTAssertNil(other.top)
        XCTAssertNil(LiveStillLogic.shape("R1T").wheels)
    }

    func testOnlyRiviansSidePictureIsUsed() {
        let images = [VehicleImage(url: "https://pictures.invalid/34.png", placement: "three-quarter", design: "dark"),
                      VehicleImage(url: "https://pictures.invalid/charging.png", placement: "side-charging", design: "dark")]
        XCTAssertNil(LiveStillLogic.sidePicture(images, light: false))
        let side = [VehicleImage(url: "https://pictures.invalid/dark.png", placement: "side", design: "dark"),
                    VehicleImage(url: "https://pictures.invalid/light.png", placement: "side", design: "light")]
        XCTAssertEqual(LiveStillLogic.sidePicture(images + side, light: true)?.lastPathComponent, "light.png")
        XCTAssertEqual(LiveStillLogic.sidePicture(images + side, light: false)?.lastPathComponent, "dark.png")
    }

    func testAnR1SHasATailgateAsWellAsALiftgate() throws {
        let s = try state(#","locked":true,"doors_closed":true,"frunk_closed":true,"liftgate_closed":true,"tailgate_closed":false"#)
        XCTAssertEqual(LiveStillLogic.openMarks(s, model: "R1S").map(\.name), ["Tailgate"])
        let shut = try state(#","doors_closed":true,"liftgate_closed":true,"tailgate_closed":true"#)
        XCTAssertEqual(LiveStillLogic.knownShut(shut, model: "R1S"), "Doors, liftgate, tailgate closed")
    }

    func testAWindowInAStateWeDoNotKnowIsNeverCalledClosed() throws {
        let s = try state(shut.replacingOccurrences(of: #""window_rear_left_closed":"closed""#, with: #""window_rear_left_closed":"venting""#))
        XCTAssertNil(LiveStillLogic.closureLine(s))
        XCTAssertEqual(LiveStillLogic.knownShut(s, model: "R1S")?.contains("indows"), false)
    }

    func testProblemsOnlyWhenSomethingIsWrong() throws {
        XCTAssertEqual(LiveStillLogic.problems(try state(shut), charging: false), [])
        let s = try state(shut + #","charger_derate_status":"active","charging_disabled_all":"true","alarm_sound_status":"active""#)
        XCTAssertEqual(LiveStillLogic.problems(s, charging: true), ["Charger is running below full power", "Charging blocked by the truck", "Alarm sounding"])
        XCTAssertEqual(LiveStillLogic.problems(s, charging: false), ["Charging blocked by the truck", "Alarm sounding"])
    }

    func testOnlyWordsThatMeanOnAreOn() throws {
        for word in ["faulty", "disengaged", "snoozed"] {
            XCTAssertFalse(LiveStillLogic.isOn(word), word)
        }
        let s = try state(shut + #","alarm_sound_status":"faulty""#)
        XCTAssertEqual(LiveStillLogic.problems(s, charging: false), [])
        XCTAssertTrue(LiveStillLogic.isOn("Active"))
    }

    func testOnlyKnownBadBatteryAndWiperWordsWarn() throws {
        let harmless = try state(shut + #","twelve_volt_battery_health":"good","wiper_fluid_state":"ok""#)
        XCTAssertEqual(LiveStillLogic.problems(harmless, charging: false), [])
        let bad = try state(shut + #","twelve_volt_battery_health":"low_battery","wiper_fluid_state":"fluid_empty""#)
        XCTAssertEqual(LiveStillLogic.problems(bad, charging: false), ["12V battery: low", "Wiper fluid: fluid empty"])
    }

    func testPreconditioningNotReportedIsNotOff() {
        XCTAssertNil(LiveStillLogic.precondition("undefined"))
        XCTAssertNil(LiveStillLogic.precondition("unknown"))
        XCTAssertEqual(LiveStillLogic.precondition("not_preconditioning"), "off")
    }

    func testOnlyAnR1THasATonneau() throws {
        let s = try state(#","locked":true,"tonneau_closed":false"#)
        XCTAssertNil(LiveStillLogic.closureLine(s, model: "R1S"))
        XCTAssertEqual(LiveStillLogic.closureLine(s, model: "R1T"), "Open: tonneau")
    }

    func testATireRivianFlagsWithoutAPressureIsNamed() throws {
        let s = try state(shut + #","tire_pressure_rr_bar":0,"tire_pressure_status_rr":"warning_soft""#)
        XCTAssertEqual(LiveStillLogic.problems(s, charging: false), ["Rear right tire low"])
    }

    func testATruckOutOfTouchShowsNoChargingSession() {
        XCTAssertTrue(LiveStillLogic.showsSession(kind: .charging, streaming: true))
        XCTAssertFalse(LiveStillLogic.showsSession(kind: .charging, streaming: false))
    }

    func testParkedRowsInTheWebsOrderAndNoDashes() throws {
        let previous = DisplayUnits.demo
        DisplayUnits.demo = true
        defer { DisplayUnits.demo = previous }
        let battery = LiveStillLogic.batteryRows(try state(), vehicle: vehicle, charging: false)
        XCTAssertEqual(battery.map(\.label), ["Battery temperature", "Cells", "Cabin", "Charge limit", "Plug"])
        XCTAssertEqual(battery.map(\.value), ["81°F", "75 to 82°F", "54°F", "80%", "Not connected"])
        let truck = LiveStillLogic.truckRows(try state(), metric: false)
        XCTAssertEqual(truck.map(\.label), ["12V battery", "Wiper fluid", "Odometer", "Software", "Gear Guard", "Power", "Altitude"])
        XCTAssertEqual(truck.map(\.value), ["Normal", "Normal", "12,427 mi", "2026.00.0", "Armed", "Awake", "787 ft"])
    }

    func testChargingDropsWhatTheSessionSays() throws {
        let rows = LiveStillLogic.batteryRows(try state(#","time_to_end_mins":90,"charger_state":"charging_active""#), vehicle: vehicle, charging: true)
        XCTAssertFalse(rows.contains { ["Charge limit", "Plug", "Charger", "Time to full"].contains($0.label) })
    }

    func testTheChargerRowNeedsSomethingPluggedIn() throws {
        let done = #","charger_state":"charging_complete""#
        let unplugged = LiveStillLogic.batteryRows(try state(done), vehicle: vehicle, charging: false)
        XCTAssertFalse(unplugged.contains { $0.label == "Charger" })
        let plugged = LiveStillLogic.batteryRows(try state(done + #","charger_status":"chrgr_sts_connected_no_chrg""#), vehicle: vehicle, charging: false)
        XCTAssertTrue(plugged.contains { $0.label == "Charger" })
        let silent = LiveStillLogic.batteryRows(try state(done + #","charger_status":"""#), vehicle: vehicle, charging: false)
        XCTAssertTrue(silent.contains { $0.label == "Charger" }, "a plug status not reported says nothing about the plug")
    }

    func testTheChargePortRowIsDroppedWhileCharging() throws {
        let open = try state(#","charge_port_state":"open""#)
        XCTAssertFalse(LiveStillLogic.batteryRows(open, vehicle: vehicle, charging: true).contains { $0.label == "Charge port" })
        XCTAssertTrue(LiveStillLogic.batteryRows(open, vehicle: vehicle, charging: false).contains { $0.label == "Charge port" })
    }

    func testAFailedPictureIsTriedAgainWhenNowIsLookedAtAgain() throws {
        let one = try XCTUnwrap(URL(string: "https://example.com/one.webp")), two = try XCTUnwrap(URL(string: "https://example.com/two.webp"))
        var retry = PictureRetry()
        XCTAssertTrue(retry.shows(one))
        retry.failed(one)
        XCTAssertFalse(retry.shows(one), "its place is dropped")
        XCTAssertTrue(retry.shows(two), "another address is asked for")
        retry.looked(false)
        XCTAssertFalse(retry.shows(one), "leaving the screen asks for nothing")
        retry.looked(true)
        XCTAssertTrue(retry.shows(one))
        XCTAssertFalse(retry.shows(nil))
    }

    func testAModelThatCannotReportOutsideTemperatureHasNoRow() throws {
        var v = vehicle
        v.fieldSupport = try JSON.decoder().decode(Vehicle.self, from: Data(#"{"id":"v1","vin":"","name":"","model":"R1S","field_support":{"outside_temp":"unavailable"}}"#.utf8)).fieldSupport
        XCTAssertEqual(v.fieldSupport, ["outside_temp": "unavailable"])
        let rows = LiveStillLogic.batteryRows(try state(#","outside_temp_c":20"#), vehicle: v, charging: false)
        XCTAssertFalse(rows.contains { $0.label == "Outside" })
    }

    func testEnergySplitOnlyWhenEnoughWentElsewhere() {
        var session = LiveSession(active: true)
        session.packKwh = 15.6
        session.thermalKwh = 0.9
        session.systemKwh = 0.4
        XCTAssertEqual(LiveStillLogic.energySplit(session).map(\.name), ["Battery", "Heat/cool", "Other"])
        session.thermalKwh = 0.1
        session.systemKwh = 0
        XCTAssertTrue(LiveStillLogic.energySplit(session).isEmpty)
    }

    func testFooter() {
        XCTAssertEqual(LiveStillLogic.footer(vehicle, at: Date(), time: { _ in "11:59 AM" }), "R1S · 135 kWh pack · VIN 000001 · Updated 11:59 AM")
    }
}
