import UIKit
import XCTest
@testable import Rivolt

/// The trip receipt (design_preview key trip_receipt): what the card says from the server's receipt, and that it paints.
final class TripReceiptTests: XCTestCase {
    private let la = TimeZone(identifier: "America/Los_Angeles")!
    private let us = Locale(identifier: "en_US")

    private func receipt(_ extra: String = "", rows: String? = nil, sketch: String? = nil, tripS: Int? = nil) throws -> TripReceipt {
        let rows = rows ?? """
        [{"kind":"drive","from":"Trinidad area","to":"Pueblo area","dist_m":32187,"dur_s":1800,"from_soc":90,"to_soc":70,"rounded":true},
         {"kind":"stop","name":"Stop · Pueblo area","dur_s":300,"from_soc":70,"to_soc":70},
         {"kind":"charge","name":"Example Charger","dur_s":1080,"from_soc":40,"to_soc":80,"max_kw":149.6},
         {"kind":"drive","from":"Example Charger","to":"Walsenburg area","dist_m":48280,"dur_s":2700,"from_soc":80,"to_soc":30,"rounded":true}]
        """
        let json = """
        {"depart_at":"2026-11-21T15:00:00Z","tz":"America/Los_Angeles","start_soc":90,"start":"Trinidad area","end":"Walsenburg area","rows":\(rows),
         "totals":{"dist_m":120701,"drive_s":6300,"charge_s":1080,\(tripS.map { "\"trip_s\":\($0)," } ?? "")"stops":1,"arrive_at":"2026-11-21T17:05:00Z","arrival_soc":31.5}\(sketch.map { ",\"sketch\":[\"\($0)\"]" } ?? "")\(extra)}
        """
        return try JSON.decoder().decode(TripReceipt.self, from: Data(json.utf8))
    }

    private func cost(_ low: Double?, _ high: Double?) throws -> TripCost {
        let parts = [low.map { "\"dcfc_spend_low\":\($0)" }, high.map { "\"dcfc_spend_high\":\($0)" }, "\"currency\":\"USD\""].compactMap { $0 }
        return try JSON.decoder().decode(TripCost.self, from: Data("{\(parts.joined(separator: ","))}".utf8))
    }

    /// The clock text puts a narrow no-break space before AM/PM; the words are compared with a plain one.
    private func said(_ s: String?) -> String? { s?.replacingOccurrences(of: "\u{202F}", with: " ") }

    /// The card as it is with the places on, unless a test says which parts it wants.
    private func model(_ r: TripReceipt, metric: Bool = false, name: String = "", parts: ShareParts = ShareParts(places: true), cost: TripCost? = nil, full: Bool? = nil) -> TripReceiptModel {
        TripReceiptLogic.model(r, name: name, vehicle: "R1T", metric: metric, parts: parts, cost: cost, full: full ?? (parts == .full), viewerZone: la, locale: us)
    }

    func testTheCardSaysTheRowsAndTotalsInPlainWords() throws {
        let m = model(try receipt())
        XCTAssertEqual(m.head.0, "RIVOLT · TRIP PLAN")
        XCTAssertEqual(m.head.1, "R1T")
        XCTAssertEqual(m.title, "Trinidad area → Walsenburg area")
        XCTAssertEqual(said(m.sub), "Start with 90%", "when it leaves is in Full details only")
        XCTAssertEqual(m.lines.map(\.title), ["DRIVE · ~20 mi", "Stop · Pueblo area", "CHARGE · 150 kW", "DRIVE · ~30 mi"])
        XCTAssertEqual(m.lines[0].right, "~30 min")
        XCTAssertEqual(m.lines[0].sub, "Trinidad area → Pueblo area")
        XCTAssertEqual(m.lines[0].subRight, "90% → 70%")
        XCTAssertEqual(m.lines[1].right, "5 min")
        XCTAssertEqual(m.lines[1].subRight, "", "an added stop shows the battery only when it changes")
        XCTAssertEqual(m.lines[2].right, "18 min")
        XCTAssertEqual(m.totals.map(\.label), ["Driving", "Charging · 1 stop"], "when it arrives is in Full details only")
        XCTAssertEqual(m.totals.map { said($0.value)! }, ["~1 h 15 min", "18 min"])
        XCTAssertEqual(m.big.0, "~50 mi", "the total is the sum of the rows as shown")
        XCTAssertEqual(m.big.1, "~2 h 03 min")
        XCTAssertEqual(m.footer, TripReceiptLogic.footer)
    }

    func testTheChargingLineIsTheShownChargesAndTheBigTotalIsTheWholeTrip() throws {
        let r = try receipt(tripS: 7500)
        let m = model(r)
        XCTAssertEqual(m.totals[1].value, "18 min", "the folded home charge is not in the Charging line")
        XCTAssertEqual(m.big.1, "~2 h 05 min")
    }

    func testTheClocksAreTheStartsAndTheDestinations() throws {
        let start = TripReceiptLogic.model(try receipt(#","depart_tz":"America/Denver""#), name: "", vehicle: "R1T", metric: false, parts: .full, cost: nil, full: true,
                                           viewerZone: TimeZone(identifier: "America/New_York")!, locale: us)
        XCTAssertEqual(said(start.sub), "Leave Sat, Nov 21 · 8:00 AM MST · start with 90%", "the start's clock, whoever looks")
        let ny = TripReceiptLogic.model(try receipt(), name: "", vehicle: "R1T", metric: false, parts: .full, cost: nil, full: true,
                                        viewerZone: TimeZone(identifier: "America/New_York")!, locale: us)
        XCTAssertTrue(said(ny.sub)!.contains("10:00 AM EST"), "the start's zone is not known, so the viewer's: \(ny.sub)")
        XCTAssertEqual(said(ny.totals.last?.value), "9:05 AM PST · 32%", "the arrival is the destination's")
    }

    func testALongerChargeMakesTheTimesAndTheCostTheLeastTheyCouldBe() throws {
        var r = try receipt()
        let plain = model(r, parts: .full, cost: try cost(10, 14))
        XCTAssertFalse((plain.totals.map(\.value) + [plain.text]).contains { $0.contains("or ") || $0.contains("+") })
        r.totals.longer = true
        let m = model(r, parts: .full, cost: try cost(10, 14))
        XCTAssertEqual(m.totals[1].value, "18 min or more")
        XCTAssertEqual(said(m.totals[2].value), "9:05 AM PST or later · 32%")
        XCTAssertEqual(m.big.1, "2 h 05 min")
        XCTAssertEqual(m.bigNote, "or more")
        XCTAssertFalse(m.text.contains("+"))
        XCTAssertEqual(m.cost?.value, "$10–$14")
        XCTAssertEqual(m.cost?.note, "or more")
        XCTAssertTrue(m.text.contains("$10–$14 or more"))
    }

    func testAStopWithNoPriceMakesTheCostTheLeastItCouldBeSaidOnce() throws {
        func priced(_ json: String) throws -> TripCost { try JSON.decoder().decode(TripCost.self, from: Data(json.utf8)) }
        let some = try priced(#"{"currency":"USD","dcfc_spend_low":10,"dcfc_spend_high":14,"estimate_basis":"observed","priced_stops":1,"unpriced_stops":1}"#)
        let all = try priced(#"{"currency":"USD","dcfc_spend_low":10,"dcfc_spend_high":14,"estimate_basis":"observed","priced_stops":2,"unpriced_stops":0}"#)
        let none = try priced(#"{"currency":"USD","estimate_basis":"observed","priced_stops":0,"unpriced_stops":2}"#)
        let old = try priced(#"{"currency":"USD","dcfc_spend_low":12,"dcfc_spend_high":12,"unpriced_stops":1}"#)
        var r = try receipt()
        let m = model(r, parts: .full, cost: some)
        XCTAssertEqual(m.cost?.value, "$10–$14")
        XCTAssertEqual(m.cost?.note, "or more")
        XCTAssertEqual(m.text.components(separatedBy: "or more").count, 2, "only under the cost")
        XCTAssertNil(m.bigNote)
        XCTAssertNil(model(r, parts: .full, cost: all).cost?.note)
        XCTAssertNil(model(r, parts: .full, cost: none).cost)
        XCTAssertEqual(model(r, parts: .full, cost: old).cost?.value, "$12")
        XCTAssertNil(model(r, parts: .full, cost: old).cost?.note)
        XCTAssertNil(model(r, parts: .priv, cost: some).cost)
        r.totals.longer = true
        XCTAssertEqual(model(r, parts: .full, cost: some).cost?.note, "or more", "a longer charge as well: still said once")
    }

    func testMetricAndTheUnderOneStepLeg() throws {
        let rows = """
        [{"kind":"drive","from":"A area","to":"B area","dist_m":300,"dur_s":120,"from_soc":90,"to_soc":89,"rounded":true},
         {"kind":"drive","from":"B area","to":"C area","dist_m":40000,"dur_s":1800,"from_soc":89,"to_soc":60}]
        """
        let m = model(try receipt(rows: rows), metric: true)
        XCTAssertEqual(m.lines[0].title, "DRIVE · < 5 km")
        XCTAssertEqual(m.lines[0].right, "~2 min")
        XCTAssertEqual(m.lines[1].title, "DRIVE · 40 km", "an exact leg carries no tilde")
        XCTAssertEqual(m.big.0, "~40 km")
    }

    func testTheCostLineIsOnlyThereWhenAskedForAndEstimated() throws {
        let r = try receipt(), on = ShareParts(cost: true)
        XCTAssertNil(model(r, parts: .priv, cost: try cost(12, 15)).cost, "off unless asked")
        XCTAssertNil(model(r, parts: on, cost: nil).cost, "nothing to add")
        XCTAssertNil(model(r, parts: on, cost: try cost(0, 0)).cost)
        XCTAssertEqual(model(r, parts: on, cost: try cost(12, 15)).cost, .init(label: "Charging cost (estimate)", value: "$12–$15"))
        XCTAssertEqual(model(r, parts: on, cost: try cost(14.2, 14.4)).cost?.value, "$14")
        XCTAssertEqual(model(r, parts: on, cost: try cost(nil, 9)).cost?.value, "$9")
    }

    // MARK: What each choice puts on the image

    private let line = "_p~iF~ps|U_ulLnnqC_mqNvxq`@"
    private let tripName = "Quarry weekend"
    /// Words that would say where the trip goes.
    private let places = ["Trinidad", "Pueblo", "Walsenburg", "Example Charger", "area"]

    private func card(_ parts: ShareParts) throws -> TripReceiptModel { model(try receipt(sketch: line), name: tripName, parts: parts, cost: try cost(12, 15)) }

    func testPrivateNamesNothingAndHasNoMapOrCostEvenWithTheDataAtHand() throws {
        let m = try card(.priv)
        for word in places + [tripName, "$", "Route map"] { XCTAssertFalse(m.text.contains(word), "Private says \(word): \(m.text)") }
        XCTAssertNil(m.map)
        XCTAssertEqual(m.title, "Trip plan")
        XCTAssertEqual(m.sub, "Start with 90%", "never when it leaves, even with the time at hand")
        XCTAssertEqual(m.lines.map(\.title), ["DRIVE · ~20 mi", "Stop", "CHARGE · 150 kW", "DRIVE · ~30 mi"])
        XCTAssertEqual(m.lines.map(\.sub), ["", "", "", ""])
    }

    /// Every mix of the five parts: each part is on the image exactly when it was asked for, whatever else is on.
    func testEveryMixHoldsExactlyWhatWasChosen() throws {
        for bits in 0..<32 {
            let p = ShareParts(name: bits & 1 > 0, places: bits & 2 > 0, map: bits & 4 > 0, exact: bits & 8 > 0, cost: bits & 16 > 0)
            let m = try card(p), says = TripReceiptLogic.says(p, try receipt(), full: p == .full)
            XCTAssertEqual(m.text.contains("Leave"), p == .full, "the departure, \(p)")
            XCTAssertFalse(p != .full && m.text.contains("Nov"), "the day, \(p)")
            XCTAssertEqual(m.text.contains("Arrive"), p == .full, "the arrival, \(p)")
            XCTAssertEqual(says.contains("arrival time"), p == .full, "the arrival, \(p)")
            XCTAssertEqual(says.hasPrefix("Shows your departure day and time, "), p == .full, "named first, and only then: \(p)")
            XCTAssertEqual(m.text.contains(tripName), p.name, "name, \(p)")
            for word in places { XCTAssertEqual(m.text.contains(word), p.places, "\(word), \(p)") }
            XCTAssertEqual(m.map, p.map ? [line] : nil, "map, \(p)")
            XCTAssertEqual(m.cost != nil, p.cost, "cost, \(p)")
            XCTAssertEqual(says.contains("trip name"), p.name)
            XCTAssertEqual(says.contains("start and destination areas"), p.places)
            XCTAssertEqual(says.contains("The map leaves out"), p.map)
            XCTAssertEqual(says.contains("are rounded"), !p.exact)
            XCTAssertEqual(says.contains("cost"), p.cost)
            XCTAssertEqual(says.contains("No places"), !p.places && !p.name, "a name can hold a place, so it claims none only without one")
        }
    }

    func testFullDetailsHasTheNameTheWayAndExactFigures() throws {
        let rows = """
        [{"kind":"drive","from":"Trinidad area","to":"Example Charger","dist_m":32500,"dur_s":1810,"from_soc":90,"to_soc":40},
         {"kind":"charge","name":"Example Charger","dur_s":1080,"from_soc":40,"to_soc":80,"max_kw":150},
         {"kind":"drive","from":"Example Charger","to":"Walsenburg area","dist_m":48280,"dur_s":2700,"from_soc":80,"to_soc":30}]
        """
        let m = model(try receipt(rows: rows, sketch: line, tripS: 7512), name: tripName, parts: .full, cost: try cost(12, 15))
        XCTAssertEqual(m.title, tripName)
        XCTAssertEqual(m.lines[0], .init(title: "Route", right: "", sub: "Trinidad area → Walsenburg area", subRight: ""))
        XCTAssertFalse(m.text.contains("~"), "exact figures are not said to be about: \(m.text)")
        XCTAssertEqual(m.big.0, "50 mi")
        XCTAssertEqual(m.big.1, "2 h 05 min", "the two clock times as shown")
    }

    func testAPartTheServerDidNotSendIsNotPromised() throws {
        XCTAssertNil(model(try receipt(), parts: .full).map, "the server sent no route")
        XCTAssertNil(model(try receipt(sketch: line).withEmptySketch, parts: .full).map)
        XCTAssertEqual(ShareParts.missingSays("map", failed: false), "This trip has no map that can be shared, so the image leaves it out.")
        XCTAssertEqual(ShareParts.missingSays("places and map", failed: true), "The places and map couldn't be loaded, so the image leaves them out.")
        XCTAssertNil(ShareParts.missingSays("", failed: false))
    }

    func testTheSentenceUnderTheChoices() throws {
        XCTAssertEqual(TripReceiptLogic.says(.priv, try receipt(), full: false),
                       "Shows distances and times, charge levels and charging stops. Distances and times near the start, the destination and your stops are rounded. No places and no map.")
        XCTAssertTrue(TripReceiptLogic.says(.priv, nil, full: false).hasPrefix("Shows distances and times,"), "no times of day before the receipt says so")
        XCTAssertTrue(TripReceiptLogic.says(ShareParts(name: true), try receipt(), full: false).hasSuffix(" No map."))
        XCTAssertTrue(TripReceiptLogic.says(ShareParts(map: true), try receipt(), full: false).hasSuffix(" No places are named."))
    }

    // MARK: The choices

    func testPresetsAndSwitches() {
        let has = ShareParts(name: false, places: true, map: true, exact: true, cost: false)
        XCTAssertTrue(ShareParts(places: true, map: true, exact: true).isFull(has: has), "a trip with no name or cost is full without them")
        XCTAssertFalse(ShareParts(places: true, map: true).isFull(has: has))
        XCTAssertTrue(ShareParts.priv.isPrivate)
        XCTAssertFalse(ShareParts(name: true).isPrivate, "a part with no switch here is still on for the next trip")
        XCTAssertEqual(ShareParts.full.turning(\.map, false, has: has), ShareParts(places: true, exact: true), "a hidden name or cost isn't kept on")
    }

    func testTheLastChoiceIsKeptPerAccountAndPerCard() throws {
        let suite = "share-parts-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: "a", defaults: defaults), .priv, "Private until something is chosen")
        ShareMemory.keep(.full, .receipt, userID: "a", defaults: defaults)
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: "a", defaults: defaults), .full)
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: "b", defaults: defaults), .priv, "another account on this phone")
        XCTAssertEqual(ShareMemory.parts(.trip, userID: "a", defaults: defaults), .priv, "the other card")
        ShareMemory.keep(.full, .receipt, userID: nil, defaults: defaults)
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: nil, defaults: defaults), .priv, "no account known: nothing is kept")
        defaults.set(Data("x".utf8), forKey: "rivolt.tripReceipt.b")
        XCTAssertEqual(ShareMemory.parts(.receipt, userID: "b", defaults: defaults), .priv)
    }

    /// A name the app made of the places picked, or one that holds a street address, is not offered: it would say where a person lives.
    func testASuggestedOrAddressNameIsNotShared() throws {
        func inputs(_ from: String, _ to: String, nights: Int = 0) throws -> JSONValue {
            let flags = Array(repeating: "true", count: nights).joined(separator: ",")
            return try JSONDecoder().decode(JSONValue.self, from: Data(#"{"origin":{"label":"\#(from)"},"destination":{"label":"\#(to)"},"overnight_flags":[\#(flags)]}"#.utf8))
        }
        let i = try inputs("12 Example Street, Trinidad, Colorado", "Walsenburg, Colorado")
        XCTAssertEqual(SavedTripLogic.shareableName("12 Example Street to Walsenburg", inputs: i), "")
        XCTAssertEqual(SavedTripLogic.shareableName("To Walsenburg", inputs: i), "", "this app's own suggestion from the truck")
        XCTAssertEqual(SavedTripLogic.shareableName("From 12 example street, north", inputs: i), "")
        XCTAssertEqual(SavedTripLogic.shareableName("Quarry weekend", inputs: i), "Quarry weekend")
        XCTAssertEqual(SavedTripLogic.shareableName("Trinidad to Walsenburg · 2 days", inputs: try inputs("Trinidad", "Walsenburg", nights: 1)), "", "the web's suggestion")
        XCTAssertEqual(SavedTripLogic.shareableName("Trinidad round trip", inputs: try inputs("Trinidad", "Trinidad")), "")
        XCTAssertEqual(SavedTripLogic.shareableName("Truck to Walsenburg", inputs: try inputs("Parked truck, last seen 2 h ago", "Walsenburg")), "")
        // The start was changed after the app named the trip: the old street is in the name and in no place any more.
        let moved = try inputs("Pueblo, Colorado", "Walsenburg, Colorado")
        for old in ["12 Example Street to Walsenburg", "To 12 Example Street", "12 Example Street round trip", "12 Example Street to Walsenburg · 2 days",
                    "12 Example Street round trip 2", "12 Example Street round trip (2)", " 12 Example Street round trip ", "½ Example Lane to Walsenburg"] {
            XCTAssertEqual(SavedTripLogic.shareableName(old, inputs: moved), "", old)
        }
        for own in ["Quarry weekend 2026", "Walsenburg to the quarry", "Quarry · 3 days"] {
            XCTAssertEqual(SavedTripLogic.shareableName(own, inputs: moved), own)
        }
        // A suggestion is cut at 60 characters, and saving trims the space it may end in.
        for pad in 0..<40 {
            let long = "Example Lake Visitor Center" + String(repeating: "x", count: pad), street = "1234 Example Street North"
            for (from, to) in [(long, street), (street, long), (street + String(repeating: "x", count: pad), "Walsenburg")] {
                let cut = SavedTripLogic.suggestedName(origin: from, destination: to).trimmingCharacters(in: .whitespaces)
                XCTAssertEqual(SavedTripLogic.shareableName(cut, inputs: try inputs(from, to)), "", cut)
                XCTAssertFalse(SavedTripLogic.shareableName(cut, inputs: moved).contains("1234"), cut)
            }
        }
        XCTAssertEqual(SavedTripLogic.shareableName("Quarry weekend", inputs: nil), "", "nothing to compare it with: it is left out")
    }

    func testNoDepartureTimeStartsTheLineWithTheCharge() throws {
        var r = try receipt()
        r.departAt = nil
        XCTAssertEqual(model(r, parts: .full).sub, "Start with 90%")
    }

    func testTheFileNameSaysNoPlaceDateOrName() {
        XCTAssertEqual(TripReceiptLogic.fileName, "rivolt-trip-plan.png")
    }

    func testFailureWordsNeverEchoTheServer() {
        XCTAssertEqual(TripReceiptLogic.failure(APIError.server(status: 422, message: "secret")), "This trip is too short for a receipt.")
        XCTAssertTrue(TripReceiptLogic.failure(APIError.server(status: 409, message: "secret")).hasPrefix("A receipt isn't available"))
        XCTAssertEqual(TripReceiptLogic.failure(APIError.server(status: 500, message: "secret")), "Couldn't make the receipt. Try again.")
    }

    @MainActor
    func testItPaintsAPngAsTallAsTheReceiptNeeds() throws {
        let r = try receipt(sketch: "_p~iF~ps|U_ulLnnqC_mqNvxq`@")
        // probe: what the simulator has and what each paint gives, printed before anything is asserted
        let out = ProcessInfo.processInfo.environment["PROBE_OUT"] ?? NSTemporaryDirectory()
        print("PROBE system \(UIDevice.current.systemVersion) screen scale \(UIScreen.main.scale) families \(UIFont.familyNames.count)")
        for (n, f) in [("sans", UIFont.systemFont(ofSize: 64, weight: .heavy)), ("mono", UIFont.monospacedSystemFont(ofSize: 32, weight: .regular))] {
            print("PROBE font \(n) \(f.fontName) line \(f.lineHeight) width \(("Trinidad area to Walsenburg area" as NSString).size(withAttributes: [.font: f]).width)")
        }
        let longRows = "[" + (0..<12).map { _ in #"{"kind":"drive","from":"A area","to":"B area","dist_m":80000,"dur_s":3600,"from_soc":90,"to_soc":60,"rounded":false}"# }.joined(separator: ",") + "]"
        let cases: [(String, TripReceiptModel)] = [("plain", model(r)), ("sketch", model(r, parts: ShareParts(places: true, map: true))), ("tall", model(try receipt(rows: longRows))),
            ("named", model(r, name: "The long way round to the quarry with everyone from the climbing club", parts: ShareParts(name: true, places: true))), ("plain-again", model(r))]
        for (n, m) in cases {
            let data = TripReceiptCanvas.png(m)
            let size = data.flatMap(UIImage.init(data:))?.size
            print("PROBE paint \(n) bytes \(data?.count ?? -1) size \(size?.width ?? -1)x\(size?.height ?? -1)")
            try data?.write(to: URL(fileURLWithPath: out).appendingPathComponent("\(n).png"))
        }
        let plain = try XCTUnwrap(TripReceiptCanvas.png(model(r)).flatMap(UIImage.init(data:)))
        let sketch = try XCTUnwrap(TripReceiptCanvas.png(model(r, parts: ShareParts(places: true, map: true))).flatMap(UIImage.init(data:)))
        XCTAssertEqual(plain.size.width, 1080)
        XCTAssertTrue((900...2400).contains(plain.size.height), "a receipt as tall as it needs to be: \(plain.size.height)")
        XCTAssertEqual(sketch.size.height - plain.size.height, 580, accuracy: 1, "the route adds its box")
        let long = try receipt(rows: "[" + (0..<12).map { _ in #"{"kind":"drive","from":"A area","to":"B area","dist_m":80000,"dur_s":3600,"from_soc":90,"to_soc":60,"rounded":false}"# }.joined(separator: ",") + "]")
        let tall = try XCTUnwrap(TripReceiptCanvas.png(model(long)).flatMap(UIImage.init(data:)))
        let named = try XCTUnwrap(TripReceiptCanvas.png(model(r, name: "The long way round to the quarry with everyone from the climbing club", parts: ShareParts(name: true, places: true))).flatMap(UIImage.init(data:)))
        XCTAssertGreaterThan(named.size.height, plain.size.height + 100, "a long name takes its own lines and the route moves under it")
        XCTAssertGreaterThan(tall.size.height, plain.size.height + 700, "every row is on the paper")
    }

    /// Share is off in the demo: its receipt is a POST the demo refuses (the web hides it there too).
    func testShareIsNotOfferedInTheDemo() throws {
        let on: Set<String> = ["trip_receipt"]
        let plan = try JSONDecoder().decode(JSONValue.self, from: Data(#"{"Routes":[{"Geometry":"abc"}]}"#.utf8))
        XCTAssertTrue(SavedTripLogic.offersShare(designPreview: on, isDemo: false, plan: plan))
        XCTAssertFalse(SavedTripLogic.offersShare(designPreview: on, isDemo: true, plan: plan))
        XCTAssertFalse(SavedTripLogic.offersShare(designPreview: [], isDemo: false, plan: plan))
        XCTAssertFalse(SavedTripLogic.offersShare(designPreview: on, isDemo: false, plan: nil))
    }

    /// Share is offered only where the server can make a receipt: a one-day plan with its route line. A multi-day trip, a plan with no line
    /// and a line at another precision get a 409 there, which left the sheet a dead end (build 111).
    func testShareNeedsAOneDayPlanWithItsLine() throws {
        func plan(_ json: String) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: Data(json.utf8)) }
        XCTAssertTrue(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[{"Geometry":"abc"}]}"#)))
        XCTAssertTrue(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[{"Geometry":"abc","GeometryPrecision":6}]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[{"Geometry":"abc","GeometryPrecision":5}]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[{"Geometry":""}]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[{"TotalDriveDistanceMeters":5}]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: try plan(#"{"Routes":[]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: try plan(#"{"kind":"multiday","days":[{"Routes":[{"Geometry":"abc"}]}]}"#)))
        XCTAssertFalse(SavedTripLogic.receiptPossible(plan: nil))
    }

    /// Writes the receipt PNGs when RECEIPT_DUMP names a directory and RECEIPT_JSON the server's receipt (not part of the suite otherwise).
    @MainActor
    func testDumpReceiptPNGs() throws {
        let env = ProcessInfo.processInfo.environment
        guard let dir = env["RECEIPT_DUMP"], let file = env["RECEIPT_JSON"] else { throw XCTSkip("RECEIPT_DUMP / RECEIPT_JSON not set") }
        let r = try JSON.decoder().decode(TripReceipt.self, from: Data(contentsOf: URL(fileURLWithPath: file)))
        for (name, parts) in [("private", ShareParts.priv), ("map", ShareParts(map: true)), ("full", .full)] {
            let m = model(r, name: "Quarry weekend", parts: parts, cost: try cost(24, 31))
            try XCTUnwrap(TripReceiptCanvas.png(m)).write(to: URL(fileURLWithPath: dir).appendingPathComponent("ios-receipt-\(name).png"))
        }
    }
}

private extension TripReceipt {
    var withEmptySketch: TripReceipt { var r = self; r.sketch = []; return r }
}
