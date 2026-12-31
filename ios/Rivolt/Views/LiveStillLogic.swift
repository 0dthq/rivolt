import CoreGraphics
import Foundation

/// What the Live page says about a truck that is parked or charging (design_preview key ios_live_v2): the web's `LiveStill`, `LiveFacts` and
/// `LiveTruck`, in the same order and words. A value the truck does not report has no row.
enum LiveStillLogic {
    struct Row: Equatable, Identifiable {
        var id: String { label }
        let label: String
        let value: String
    }

    static let allShut = "All closed and locked"

    // MARK: Words

    static func title(_ s: String?) -> String? {
        guard let s, !s.isEmpty, !["undefined", "unknown"].contains(s.lowercased()) else { return nil }
        return s.replacingOccurrences(of: "_", with: " ").split(separator: " ", omittingEmptySubsequences: false)
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    static func boolish(_ s: String?) -> String? {
        guard let s, !s.isEmpty else { return nil }
        switch s.lowercased() {
        case "true", "on", "active", "1": return "yes"
        case "false", "off", "inactive", "0": return "no"
        default: return title(s)
        }
    }

    /// The web's words for on; any other word is not on.
    static func isOn(_ s: String?) -> Bool { ["true", "on", "active", "1"].contains((s ?? "").lowercased().trimmingCharacters(in: .whitespaces)) }

    /// The alarm, by the words the truck is known to send; any other says nothing.
    static func alarm(_ s: String?) -> String? {
        switch (s ?? "").lowercased() {
        case "true", "on", "active", "1": return "Sounding"
        case "false", "off", "inactive", "0": return "Off"
        default: return nil
        }
    }

    /// The charging session shows only while the truck is in touch: a stale or offline one last seen charging reads as parked.
    static func showsSession(kind: NowSnapshot.State, streaming: Bool) -> Bool { kind == .charging && streaming }

    static func precondition(_ s: String?) -> String? {
        guard let s, !s.isEmpty else { return nil }
        switch s.lowercased() {
        case "undefined", "unknown": return nil
        case "not_preconditioning": return "off"
        case "preconditioning": return "on"
        case "preconditioned": return "ready"
        default: return title(s)
        }
    }

    static func twelveVolt(_ s: String?) -> String? {
        guard let s, !s.isEmpty else { return nil }
        switch s.lowercased() {
        case "normal_operation", "normal": return "Normal"
        case "low_battery", "low": return "Low"
        case "critical_battery", "critical": return "Critical"
        default: return title(s)
        }
    }

    static func chargerState(_ s: String) -> String {
        ["charger_disconnected": "disconnected", "charger_connected": "connected", "charging_active": "active",
         "charging_complete": "complete", "charging_ready": "ready"][s] ?? s
    }

    static func duration(mins: Double) -> String {
        if mins < 60 { return "\(Int(mins.rounded())) min" }
        let h = Int(mins / 60), m = Int(mins.truncatingRemainder(dividingBy: 60).rounded())
        return m == 0 ? "\(h)h" : "\(h)h \(m)m"
    }

    static func heading(_ deg: Double?) -> String? {
        guard let deg, deg.isFinite, deg > 0 else { return nil }
        let dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
        return "\(dirs[Int((deg / 45).rounded()) % 8]) · \(Int(deg.rounded()))°"
    }

    static func isPluggedIn(_ s: VehicleState) -> Bool { (s.chargerStatus ?? "").lowercased().hasPrefix("chrgr_sts_connected") }

    static func chargingFieldsVisible(_ s: VehicleState) -> Bool {
        if (s.chargingTimeEstimationValidity ?? "").lowercased() == "invalid" { return false }
        let cs = s.chargerState ?? ""
        return cs.contains("charging") || cs.contains("ready") || (s.chargerPowerKw ?? 0) > 0
    }

    // MARK: Closures

    /// The doors' bits in `closures_open` (internal/rivian/closures.go).
    private static let doorBits: [(Int, String)] = [(1 << 10, "front left"), (1 << 11, "front right"), (1 << 12, "rear left"), (1 << 13, "rear right")]

    private static func known(_ s: VehicleState, _ name: String) -> Bool { !(s.closuresUnreported ?? []).contains(name) }

    private static func windows(_ s: VehicleState) -> [String?] {
        [s.windowFrontLeftClosed, s.windowFrontRightClosed, s.windowRearLeftClosed, s.windowRearRightClosed]
    }

    private static func openDoorNames(_ s: VehicleState) -> [String] { doorBits.filter { (s.closuresOpen ?? 0) & $0.0 != 0 }.map(\.1) }

    private static func cap(_ s: String) -> String { s.prefix(1).uppercased() + s.dropFirst() }

    /// What is open or unlocked, in one line. "All closed and locked" only when the truck reported every door, closure, lock and window.
    static func closureLine(_ s: VehicleState, model: String? = nil) -> String? {
        let doors = openDoorNames(s).map { "\($0) door" }
        let parts: [(String, Bool)] = [
            (doors.isEmpty ? "a door" : doors.joined(separator: ", "), known(s, "doors") && s.doorsClosed == false),
            ("frunk", known(s, "frunk") && s.frunkClosed == false),
            ("liftgate", known(s, "liftgate") && s.liftgateClosed == false),
            ("tailgate", known(s, "tailgate") && s.tailgateClosed == false),
            // Only the R1T has a tonneau.
            ("tonneau", (model ?? "").isEmpty || model == "R1T" ? known(s, "tonneau") && s.tonneauClosed == false : false),
            ("a window", windows(s).contains("open")),
        ]
        let open = parts.filter(\.1).map(\.0)
        let unlocked = known(s, "locked") && s.locked == false
        if !open.isEmpty { return "Open: \(open.joined(separator: ", "))\(unlocked ? " · Unlocked" : "")" }
        if unlocked { return "Unlocked" }
        return s.closuresComplete == true && windows(s).allSatisfy({ $0 == "closed" }) ? allShut : nil
    }

    /// Short of "All closed and locked" (the truck left something unreported), only what it did report.
    static func knownShut(_ s: VehicleState, model: String) -> String? {
        let r1t = model == "R1T"
        var reported: [(String, Bool?)] = [("doors", s.doorsClosed), ("frunk", s.frunkClosed)]
        reported += r1t ? [("tailgate", s.tailgateClosed), ("tonneau", s.tonneauClosed)] : [("liftgate", s.liftgateClosed), ("tailgate", s.tailgateClosed)]
        var names = reported.filter { known(s, $0.0) && $0.1 == true }.map(\.0)
        if windows(s).allSatisfy({ $0 == "closed" }) { names.append("windows") }
        var parts: [String] = []
        if !names.isEmpty { parts.append("\(cap(names.joined(separator: ", "))) closed") }
        if known(s, "locked"), s.locked == true { parts.append("Locked") }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    // MARK: The yellow box

    static func chargerWarning(charging: Bool, _ s: VehicleState) -> String? {
        if s.chargerStatus == "chrgr_sts_fault" { return "Charger fault" }
        if charging, s.chargerDerateStatus == "active" { return "Charger is running below full power" }
        return nil
    }

    /// The low wheels, with the pressure when the wheel sent one, without a number when only Rivian's word says so.
    static func tireWarnings(_ s: VehicleState) -> [String] {
        let wheels: [(String, Double?, String?)] = [
            ("Front left", s.tirePressureFlBar, s.tirePressureStatusFl), ("Front right", s.tirePressureFrBar, s.tirePressureStatusFr),
            ("Rear left", s.tirePressureRlBar, s.tirePressureStatusRl), ("Rear right", s.tirePressureRrBar, s.tirePressureStatusRr),
        ]
        return wheels.compactMap { label, value, status in
            let bar = value.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
            guard TruckLogic.rivianSaysLow(status) || (bar.map { $0 < TruckLogic.lowTireBar } ?? false) else { return nil }
            return "\(label) tire low" + (bar.map { ": \(Int(($0 * 14.5038).rounded())) psi" } ?? "")
        }
    }

    /// What needs a look, only when it does.
    static func problems(_ s: VehicleState, charging: Bool, model: String? = nil) -> [String] {
        var out: [String] = []
        if let w = chargerWarning(charging: charging, s) { out.append(w) }
        if ["true", "1", "on", "yes", "active"].contains((s.chargingDisabledAll ?? "").lowercased()) { out.append("Charging blocked by the truck") }
        if let line = closureLine(s, model: model), line != allShut { out.append(line) }
        out += tireWarnings(s)
        // Only the words known to be bad: any other word the truck sends is no warning.
        if let twelve = twelveVolt(s.twelveVoltBatteryHealth), twelve == "Low" || twelve == "Critical" { out.append("12V battery: \(twelve.lowercased())") }
        if let wiper = title(s.wiperFluidState)?.lowercased(), wiper.contains("low") || wiper.contains("empty") { out.append("Wiper fluid: \(wiper)") }
        if alarm(s.alarmSoundStatus) == "Sounding" { out.append("Alarm sounding") }
        return out
    }

    // MARK: The two cards

    private static func rows(_ all: [(String, String?)]) -> [Row] {
        all.compactMap { label, value in value.flatMap { $0.isEmpty ? nil : Row(label: label, value: cap($0)) } }
    }

    private static func positive(_ v: Double?) -> Double? { v.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
    private static func temperature(_ c: Double?) -> String? { c.flatMap { $0.isFinite && $0 != 0 ? NowComfort.wholeDegrees(celsius: $0) : nil } }

    /// The coldest and warmest cell, to read beside the battery's temperature: "75 to 82°F".
    static func cells(_ s: VehicleState) -> String? {
        guard let lo = temperature(s.packTempMinC), let hi = temperature(s.packTempMaxC), lo != hi else { return nil }
        return "\(lo.prefix { $0 != "°" }) to \(hi)"
    }

    static func batteryRows(_ s: VehicleState, vehicle: Vehicle, charging: Bool) -> [Row] {
        let level = { (key: String) in vehicle.fieldSupport?[key] }
        let target = positive(s.tripTargetSocPct).flatMap { pct -> String? in
            guard chargingFieldsVisible(s), level("trip_target") != "unavailable" else { return nil }
            let at = "\(Int(pct.rounded()))%"
            return positive(s.tripTargetMinsRemaining).map { "\(at) · \(duration(mins: $0))" } ?? at
        }
        return rows([
            ("Battery temperature", temperature(s.packTempAvgC)),
            ("Cells", cells(s)),
            ("Cabin", temperature(s.cabinTempC)),
            ("Outside", level("outside_temp") == "unavailable" ? nil : temperature(s.outsideTempC)),
            ("Preconditioning", precondition(s.cabinPreconditioningStatus)),
            ("Pet Comfort", isOn(s.petModeStatus) ? "On" : nil),
            ("Cabin hold", isOn(s.cabinHoldStatus) ? "On" : nil),
            // While it charges the session's bar shows the limit and the plug is plainly in.
            ("Charge limit", charging ? nil : positive(s.chargeTargetPct).map { "\(Int($0.rounded()))%" }),
            ("Plug", charging || (s.chargerStatus ?? "").isEmpty ? nil : isPluggedIn(s) ? "Connected" : "Not connected"),
            // While it charges the port is open as a matter of course, above a line saying everything is closed.
            ("Charge port", charging || (s.chargePortState ?? "").isEmpty ? nil : s.chargePortState?.lowercased() == "open" ? "open" : "closed"),
            // With nothing plugged in the charger's last word ("Complete") is about a charger the truck has left.
            ("Charger", charging || (!(s.chargerStatus ?? "").isEmpty && !isPluggedIn(s)) ? nil : positive(s.chargerPowerKw).map { "\(NumberText.fixed($0, 1)) kW" } ?? s.chargerState.map(chargerState)),
            (level("charge_time_remaining") == "estimate" ? "Time to full (estimate)" : "Time to full",
             charging || !chargingFieldsVisible(s) ? nil : positive(s.timeToEndMins).map { duration(mins: $0) }),
            ("Trip target", target),
        ])
    }

    static func truckRows(_ s: VehicleState, metric: Bool = DisplayUnits.distanceMetric) -> [Row] {
        let grouped = { (v: Double) in Int(v.rounded()).formatted(.number.grouping(.automatic).locale(Locale(identifier: "en_US"))) }
        let odometer = positive(s.odometerKm).map { metric ? "\(grouped($0)) km" : "\(grouped($0 * 0.6213711922)) mi" }
        let altitude = s.altitudeM.flatMap { m in m.isFinite && m != 0 ? (metric ? "\(grouped(m)) m" : "\(grouped(m * 3.2808399)) ft") : nil }
        let current = s.otaCurrentVersion ?? ""
        let available = s.otaAvailableVersion ?? ""
        let update = current.isEmpty || available.isEmpty || available == "0.0.0" || available == current ? nil : available
        let step = OtaStep(s)
        let installing = step == nil ? positive(s.otaInstallProgress).map { "\(Int($0.rounded()))%" } : nil
        let power = (s.powerState ?? "").isEmpty ? nil : ["sleep", "standby"].contains(s.powerState ?? "") ? "Asleep" : "Awake"
        let driver = s.activeDriverName?.trimmingCharacters(in: .whitespaces)
        return rows([
            ("12V battery", twelveVolt(s.twelveVoltBatteryHealth)),
            ("Wiper fluid", title(s.wiperFluidState)),
            ("Odometer", odometer),
            ("Software", current),
            ("Update", update),
            ("Update status", step?.line ?? title(s.otaStatus)),
            ("Installing", installing),
            ("Gear Guard", s.gearGuardLocked?.lowercased() == "locked" || isOn(s.gearGuardLocked) ? "Armed" : nil),
            ("Alarm", alarm(s.alarmSoundStatus)),
            ("Power", power),
            ("Drive mode", (s.driveMode ?? "").isEmpty ? nil : NowSlotModel.driveModeWords(s.driveMode ?? "")),
            ("Heading", heading(s.headingDeg)),
            ("Altitude", altitude),
            ("Driver", driver),
        ])
    }

    // MARK: The drawing

    // MARK: The truck's picture

    /// All coordinates are pixels of Rivian's 1080x708 side picture: the truck's left side, nose to the left (the web's `LiveTruck`).
    struct Shape {
        let crop: CGRect
        /// Where the tire pressures stand; nil for a model whose picture was not measured.
        var wheels: (front: CGFloat, rear: CGFloat)?
        /// The charge port's sign.
        var port: CGPoint?
        var parts: [String: [CGPoint]] = [:]
    }

    static let pictureSize = CGSize(width: 1080, height: 708)

    private static func points(_ p: [(CGFloat, CGFloat)]) -> [CGPoint] { p.map { CGPoint(x: $0.0, y: $0.1) } }

    static let r1s = Shape(
        crop: CGRect(x: 80, y: 180, width: 910, height: 355), wheels: (front: 246, rear: 789), port: CGPoint(x: 137, y: 368),
        parts: [
            "front-door": points([(350, 298), (548, 298), (545, 422), (350, 422)]),
            "rear-door": points([(550, 298), (743, 298), (745, 348), (718, 372), (698, 422), (549, 422)]),
            "front-window": points([(414, 262), (466, 222), (540, 222), (532, 293), (420, 295)]),
            "rear-window": points([(571, 221), (725, 221), (722, 291), (571, 293)]),
            "frunk": points([(112, 322), (172, 303), (300, 292), (344, 297), (338, 308), (180, 317), (118, 332)]),
            "liftgate": points([(920, 213), (949, 216), (969, 305), (937, 306)]),
            "tailgate": points([(937, 322), (969, 325), (973, 385), (938, 396)]),
        ])
    /// A model whose picture was not measured: a wider crop, no outlines, and nothing placed by where its wheels might be.
    static let otherShape = Shape(crop: CGRect(x: 60, y: 150, width: 960, height: 410))

    static func shape(_ model: String) -> Shape { model == "R1S" ? r1s : otherShape }

    /// The whole truck from its side or nothing: the figures are drawn on that view only.
    static func sidePicture(_ images: [VehicleImage]?, light: Bool) -> URL? {
        VehiclePicture.pick((images ?? []).filter { VehiclePicture.canon($0.placement) == "side" }, wants: ["side"], light: light)
    }

    struct Mark: Equatable {
        let key: String
        let name: String
    }

    /// What is open, one entry per part. The picture shows the left side, so the name says which side.
    static func openMarks(_ s: VehicleState, model: String) -> [Mark] {
        let doors = known(s, "doors") && s.doorsClosed == false ? openDoorNames(s) : []
        let glass = ["front left": s.windowFrontLeftClosed, "front right": s.windowFrontRightClosed,
                     "rear left": s.windowRearLeftClosed, "rear right": s.windowRearRightClosed]
        var out: [Mark] = []
        for row in ["front", "rear"] {
            for kind in ["door", "window"] {
                let sides = ["left", "right"].filter { kind == "door" ? doors.contains("\(row) \($0)") : (glass["\(row) \($0)"] ?? nil) == "open" }
                if sides.isEmpty { continue }
                out.append(Mark(key: "\(row)-\(kind)", name: sides.count == 2 ? "Both \(row) \(kind)s" : "\(cap(row)) \(sides[0]) \(kind)"))
            }
        }
        let r1t = model == "R1T"
        let simple: [(String, Bool, Bool?)] = [
            ("frunk", true, s.frunkClosed), ("liftgate", !r1t, s.liftgateClosed), ("tailgate", true, s.tailgateClosed), ("tonneau", r1t, s.tonneauClosed),
        ]
        for (name, has, closed) in simple where has && known(s, name) && closed == false { out.append(Mark(key: name, name: cap(name))) }
        return out
    }

    /// A door and a window of one row share one name: "Front left door, window", or the window in full when it is on another side.
    static func named(_ marks: [Mark]) -> [(name: String, keys: [String])] {
        func rowOf(_ key: String) -> String { String(key.prefix { $0 != "-" }) }
        func side(_ name: String) -> String { name.split(separator: " ").dropLast().joined(separator: " ") }
        return marks.compactMap { m in
            let other = marks.first { $0.key != m.key && rowOf($0.key) == rowOf(m.key) }
            guard let other else { return (m.name, [m.key]) }
            if m.key.hasSuffix("-window") { return nil }
            let name = side(other.name) == side(m.name) ? "\(m.name), window" : "\(m.name), \(other.name.lowercased())"
            return (name, [m.key, other.key])
        }
    }

    /// One name over the picture, centred at `at` on row `row`; `x` is its part's middle and `top` its part's top, when it has an outline.
    struct Name: Equatable {
        let text: String
        let x: CGFloat
        var top: CGFloat?
        var at: CGFloat = 0
        var row = 0
    }

    /// A character of a name and a row of names, in picture pixels, on a phone.
    static let nameChar: CGFloat = 17
    static let nameRow: CGFloat = 48
    private static let nameGap: CGFloat = 20

    /// Names in rows above the picture: each centred over its part where there is room, pushed aside where there is not, and on a new row
    /// when the line is full.
    static func placeNames(_ items: [Name], from x: CGFloat, width: CGFloat, charWidth: CGFloat = nameChar) -> [Name] {
        var rows: [[Name]] = []
        var used: CGFloat = 0
        for item in items.sorted(by: { $0.x < $1.x }) {
            let need = CGFloat(item.text.count) * charWidth + nameGap
            if rows.isEmpty || used + need > width + nameGap { rows.append([]); used = 0 }
            rows[rows.count - 1].append(item)
            used += need
        }
        return rows.enumerated().flatMap { row, items in
            var out = items
            func half(_ n: Name) -> CGFloat { CGFloat(n.text.count) * charWidth / 2 }
            var edge = x
            for i in out.indices {
                out[i].row = row
                out[i].at = max(out[i].x, edge + half(out[i]))
                edge = out[i].at + half(out[i]) + nameGap
            }
            edge = x + width
            for i in out.indices.reversed() {
                out[i].at = min(out[i].at, edge - half(out[i]))
                edge = out[i].at - half(out[i]) - nameGap
            }
            return out
        }
    }

    /// The names for what is open, placed. A part with no outline takes an even share of the width.
    static func names(_ marks: [Mark], shape: Shape, charWidth: CGFloat = nameChar) -> [Name] {
        let spots = named(marks).enumerated().map { i, m -> Name in
            let polys = m.keys.compactMap { shape.parts[$0] }
            let xs = polys.first?.map(\.x)
            let x = xs.map { ($0.min()! + $0.max()!) / 2 } ?? shape.crop.minX + shape.crop.width * CGFloat(i + 1) / CGFloat(marks.count + 1)
            return Name(text: m.name, x: x, top: polys.flatMap { $0 }.map(\.y).min())
        }
        return placeNames(spots, from: shape.crop.minX, width: shape.crop.width, charWidth: charWidth)
    }

    // MARK: Page top and bottom

    /// "R1S · 135 kWh pack · VIN 000001 · Updated 11:59 AM".
    static func footer(_ v: Vehicle, at: Date?, time: (Date) -> String = { $0.formatted(date: .omitted, time: .shortened) }) -> String {
        [v.model, v.trimName ?? "", (v.modelYear ?? 0) > 0 ? "\(v.modelYear ?? 0)" : "",
         (v.packKwh ?? 0) > 0 ? "\(Int((v.packKwh ?? 0).rounded())) kWh pack" : "",
         v.vin.isEmpty ? "" : "VIN \(v.vin.suffix(6))", at.map { "Updated \(time($0))" } ?? ""]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// Where the charger's energy went, when enough of it went elsewhere than the battery.
    static func energySplit(_ session: LiveSession) -> [(name: String, kwh: Double)] {
        let parts = [("Battery", session.packKwh), ("Heat/cool", session.thermalKwh), ("Outlets", session.outletsKwh), ("Other", session.systemKwh)]
            .filter { $0.1 >= 0.05 }
        let total = parts.reduce(0) { $0 + $1.1 }
        let elsewhere = parts.filter { $0.0 != "Battery" }.reduce(0) { $0 + $1.1 }
        guard parts.contains(where: { $0.0 == "Battery" }), elsewhere >= total * 0.05 else { return [] }
        return parts.map { (name: $0.0, kwh: $0.1) }
    }
}
