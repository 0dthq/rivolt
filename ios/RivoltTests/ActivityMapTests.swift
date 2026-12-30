import MapLibre
import SwiftUI
import XCTest
@testable import Rivolt

/// The Activity map: the two lists narrowed to DA's fields, the month on the phone, the power buckets, what a tap
/// opens, and the map itself (sources, layers, the filter and the camera).
@MainActor
final class ActivityMapTests: XCTestCase {
    private let utc: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }()

    private func drive(_ id: String, _ at: String, polyline: String? = nil) -> String {
        let route = polyline.map { #""RoutePolyline":"\#($0)","# } ?? ""
        return #"{"ID":"\#(id)","VehicleID":"veh-fixture","StartedAt":"\#(at)","EndedAt":"\#(at)",\#(route)"StartLat":32.7767,"StartLon":-96.797,"EndLat":32.79,"EndLon":-96.81,"DistanceMi":3.2,"EstimatedCost":0.4,"Place":"away","StartAddress":"x"}"#
    }

    private func charge(_ id: String, _ at: String, kw: Double = 7, kind: String? = "ac", lat: Double = 32.7767) -> String {
        let k = kind.map { #""kind":"\#($0)","# } ?? ""
        return #"{"ID":"\#(id)","VehicleID":"veh-fixture","StartedAt":"\#(at)","EndedAt":"\#(at)",\#(k)"Lat":\#(lat),"Lon":-96.797,"MaxPowerKW":\#(kw),"Cost":12,"place":"home","Network":"EVgo","km_from_home":0.1}"#
    }

    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSON.decoder().decode(type, from: Data(json.utf8))
    }

    func testTheListsDecodeOnlyDAsFields() throws {
        let d = try decode(MapDrive.self, drive("d1", "2026-10-03T10:00:00Z", polyline: "_p~iF~ps|U_ulLnnqC"))
        XCTAssertEqual(Mirror(reflecting: d).children.compactMap(\.label), ["id", "startedAt", "startLat", "startLon", "endLat", "endLon", "routePolyline"])
        XCTAssertEqual(d.points.count, 2)
        let c = try decode(MapCharge.self, charge("c1", "2026-10-03T12:00:00Z"))
        XCTAssertEqual(Mirror(reflecting: c).children.compactMap(\.label), ["id", "startedAt", "lat", "lon", "maxPowerKW", "kind"])
        // No stored trace: the straight line between the ends.
        let straight = try decode(MapDrive.self, drive("d2", "2026-10-03T10:00:00Z"))
        XCTAssertEqual(straight.points, [.init(lat: 32.7767, lon: -96.797), .init(lat: 32.79, lon: -96.81)])
    }

    func testTheWebsPowerBuckets() throws {
        XCTAssertEqual(try decode(MapCharge.self, charge("a", "2026-10-03T12:00:00Z", kw: 7, kind: "dcfc")).bucket, .fast)
        XCTAssertEqual(try decode(MapCharge.self, charge("b", "2026-10-03T12:00:00Z", kw: 150, kind: nil)).bucket, .fast)
        XCTAssertEqual(try decode(MapCharge.self, charge("c", "2026-10-03T12:00:00Z", kw: 11.9, kind: "ac")).bucket, .l2)
        XCTAssertEqual(try decode(MapCharge.self, charge("c2", "2026-10-03T12:00:00Z", kw: 12.1, kind: "ac")).bucket, .fast, "over the AC ceiling it is DC: Fast")
        XCTAssertEqual(try decode(MapCharge.self, charge("c3", "2026-10-03T12:00:00Z", kw: 24, kind: "ac")).bucket, .fast)
        XCTAssertEqual(try decode(MapCharge.self, charge("d", "2026-10-03T12:00:00Z", kw: 7)).bucket, .l2)
        XCTAssertEqual(try decode(MapCharge.self, charge("e", "2026-10-03T12:00:00Z", kw: 1.4)).bucket, .l1)
        XCTAssertEqual(MapCharge.Bucket.allCases.map(\.label), ["Fast", "Medium", "Outlet"])
    }

    private final class Fake: ActivityMapSource, @unchecked Sendable {
        var drives: [MapDrive] = []
        var charges: [MapCharge] = []
        var fail = false
        private(set) var reads = 0
        func mapDrives(vehicleID: String) async throws -> [MapDrive] {
            reads += 1
            if fail { throw APIError.server(status: 500, message: "no") }
            return drives
        }
        func mapCharges(vehicleID: String) async throws -> [MapCharge] {
            if fail { throw APIError.server(status: 500, message: "no") }
            return charges
        }
    }

    func testTheModelKeepsTheMonthAndForgetsItOnAnotherMonthOrSignOut() async throws {
        let src = Fake()
        src.drives = [try decode(MapDrive.self, drive("oct", "2026-10-03T10:00:00Z")), try decode(MapDrive.self, drive("sep", "2026-09-30T23:00:00Z"))]
        src.charges = [try decode(MapCharge.self, charge("c-oct", "2026-10-04T10:00:00Z")),
                       try decode(MapCharge.self, charge("c-nofix", "2026-10-05T10:00:00Z", lat: 0)).withLon(0)]
        let model = ActivityMapModel()
        let oct = PeriodMonth(containing: utc.date(from: DateComponents(year: 2026, month: 10, day: 15))!, calendar: utc)
        await model.load(source: src, vehicleID: "veh-fixture", month: oct, calendar: utc)
        XCTAssertEqual(model.drives.map(\.id), ["oct"])
        XCTAssertEqual(model.charges.map(\.id), ["c-oct"])
        // The same month again is not read again.
        await model.load(source: src, vehicleID: "veh-fixture", month: oct, calendar: utc)
        XCTAssertEqual(src.reads, 1)
        // Another month: only its rows.
        await model.load(source: src, vehicleID: "veh-fixture", month: oct.shifted(by: -1, calendar: utc), calendar: utc)
        XCTAssertEqual(model.drives.map(\.id), ["sep"])
        XCTAssertTrue(model.charges.isEmpty)
        // Sign-out or another server.
        model.clear()
        XCTAssertTrue(model.drives.isEmpty)
        XCTAssertNil(model.key)
        // A failed read for another truck shows nothing of the last one.
        await model.load(source: src, vehicleID: "veh-fixture", month: oct, calendar: utc)
        src.fail = true
        await model.load(source: src, vehicleID: "veh-other", month: oct, calendar: utc)
        XCTAssertTrue(model.failed)
        XCTAssertTrue(model.drives.isEmpty)
    }

    /// Long routes are simplified (about 5 m), keeping their ends and their shape.
    func testRoutesAreSimplified() {
        let straight = (0..<500).map { DriveRoute.Point(lat: 32.7 + Double($0) * 1e-4, lon: -96.8) }
        XCTAssertEqual(ActivityMapModel.simplify(straight, tolerance: ActivityMapModel.tolerance), [straight[0], straight[499]])
        let corner = [DriveRoute.Point(lat: 0, lon: 0), .init(lat: 0.5, lon: 0.000001), .init(lat: 1, lon: 0), .init(lat: 1, lon: 1)]
        XCTAssertEqual(ActivityMapModel.simplify(corner, tolerance: ActivityMapModel.tolerance), [corner[0], corner[2], corner[3]])
        XCTAssertEqual(ActivityMapModel.simplify(Array(corner.prefix(2)), tolerance: 1), Array(corner.prefix(2)))
    }

    func testATapOpensTheDriveOrChargeOfTheMonth() throws {
        let r = try Fixture.decode(ActivityResponse.self, "activity")
        let d = r.drives[0], c = r.charges[0]
        XCTAssertEqual(ActivityLogic.item(for: .drive(id: d.id, startedAt: d.startedAt), in: r), .drive(d))
        // A round trip's later leg: its own id isn't in the list; the drive that spans it is.
        XCTAssertEqual(ActivityLogic.item(for: .drive(id: "leg-2", startedAt: d.startedAt.addingTimeInterval(60)), in: r), .drive(d))
        XCTAssertEqual(ActivityLogic.item(for: .charge(id: c.id), in: r), .charge(c))
        XCTAssertNil(ActivityLogic.item(for: .charge(id: "elsewhere"), in: r))
        XCTAssertEqual(ActivityMapRepresentable.Coordinator.pick(["id": "c1", "bucket": 0]), .charge(id: "c1"))
        XCTAssertEqual(ActivityMapRepresentable.Coordinator.pick(["id": "d1", "at": NSNumber(value: 1_800_000_000.0)]),
                       .drive(id: "d1", startedAt: Date(timeIntervalSince1970: 1_800_000_000)))
        XCTAssertNil(ActivityMapRepresentable.Coordinator.pick(["at": 1]))
    }

    func testAThereAndBackDrawsTwoLanesInTheLightMapsColours() throws {
        let road = [DriveRoute.Point(lat: 30, lon: -97), .init(lat: 32, lon: -97)]
        var drives = [ActivityMapModel.Drive(id: "o", startedAt: .now, points: road, way: .out),
                      ActivityMapModel.Drive(id: "b", startedAt: .now, points: road.reversed(), way: .back),
                      ActivityMapModel.Drive(id: "l", startedAt: .now, points: [road[1], .init(lat: 32.001, lon: -97)], way: .local)]
        XCTAssertEqual(ActivityMapModel.legendWays(drives), [.out, .back], "a hop that stays on the two ways is not named")
        drives[2] = .init(id: "l", startedAt: .now, points: [road[1], .init(lat: 32, lon: -96)], way: .local)
        XCTAssertEqual(ActivityMapModel.legendWays(drives), [.out, .back, .local])

        let coordinator = ActivityMapRepresentable.Coordinator(drives: drives, charges: [], filter: .all, onHealth: { _ in })
        let server = URL(string: "https://rivolt.example")!
        let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: false, server: server)), watch: coordinator, interactive: true)
        map.overrideUserInterfaceStyle = .light
        let deadline = Date().addingTimeInterval(5)
        while map.style?.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives")) == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        let style = try XCTUnwrap(map.style)
        let line = try XCTUnwrap(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives")) as? MLNLineStyleLayer)
        let laid = ActivityMapRepresentable.Coordinator.laid(drives, zoom: 6)
        XCTAssertNotEqual(laid.lines[0][laid.lines[0].count / 2].longitude, -97, "the way there is drawn beside the road")
        XCTAssertEqual(laid.lines[0].first?.latitude ?? 0, 30, accuracy: 1e-6, "and starts on the stored point")
        XCTAssertNotNil(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("arrows-out")))
        XCTAssertNotNil(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("arrows-back")))
        XCTAssertEqual(line.lineWidth, NSExpression(forConstantValue: WayLanes.map.line))
        XCTAssertEqual(line.lineOpacity, NSExpression(forConstantValue: 1), "solid lanes: nothing darkens where they meet")
        XCTAssertNotNil(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("casing")), "the halo on the light map")
        let light = UITraitCollection(userInterfaceStyle: .light)
        XCTAssertEqual(UIColor(TripWay.out.color(twoWays: true)).resolvedColor(with: light), UIColor(red: 0x04 / 255.0, green: 0x78 / 255.0, blue: 0x57 / 255.0, alpha: 1))
    }

    /// The phone in light, the app set to dark: the style can load before the map view has the app's dark.
    func testTheLanesTakeTheAppsDarkNotTheViews() throws {
        let road = [DriveRoute.Point(lat: 30, lon: -97), .init(lat: 32, lon: -97)]
        let drives = [ActivityMapModel.Drive(id: "o", startedAt: .now, points: road, way: .out),
                      ActivityMapModel.Drive(id: "b", startedAt: .now, points: road.reversed(), way: .back)]
        let coordinator = ActivityMapRepresentable.Coordinator(drives: drives, charges: [], filter: .all, onHealth: { _ in })
        coordinator.dark = true
        let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: true, server: URL(string: "https://rivolt.example")!)), watch: coordinator, interactive: true)
        map.overrideUserInterfaceStyle = .light
        let deadline = Date().addingTimeInterval(5)
        while map.style?.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives")) == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        let style = try XCTUnwrap(map.style)
        coordinator.styleLoaded(map, style)
        XCTAssertNil(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("casing")), "no white halo in dark")
        XCTAssertTrue(Self.has(style.image(forName: ActivityMapRepresentable.Coordinator.layerID("arrow") + "-out"), 0x34, 0xD3, 0x99), "the dark map's colour")
    }

    /// Every theme colour on the map follows the app, both ways round: the L2 ring's centre is the page's background.
    func testTheMapFollowsTheAppNotThePhone() throws {
        for dark in [true, false] {
            let coordinator = ActivityMapRepresentable.Coordinator(drives: [], charges: [MapCharge(id: "c", startedAt: .now, lat: 30, lon: -97, maxPowerKW: 9, kind: "ac")],
                                                                   filter: .all, onHealth: { _ in })
            coordinator.dark = dark
            let server = URL(string: "https://rivolt.example")!
            let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: dark, server: server)), watch: coordinator, interactive: true)
            map.overrideUserInterfaceStyle = dark ? .light : .dark
            let id = ActivityMapRepresentable.Coordinator.layerID("charge-\(MapCharge.Bucket.l2.rawValue)")
            let deadline = Date().addingTimeInterval(5)
            while map.style?.layer(withIdentifier: id) == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
            let style = try XCTUnwrap(map.style)
            UITraitCollection(userInterfaceStyle: dark ? .light : .dark).performAsCurrent { coordinator.styleLoaded(map, style) }
            let ring = try XCTUnwrap(style.layer(withIdentifier: id) as? MLNCircleStyleLayer)
            var white: CGFloat = 0
            try XCTUnwrap(ring.circleColor.constantValue as? UIColor).getWhite(&white, alpha: nil)
            XCTAssertEqual(white < 0.5, dark, "the ring's centre, app dark \(dark)")
        }
    }

    /// Light or dark switched while the page is open: the halo goes and comes, and the lines take the other colours.
    func testSwitchingLightAndDarkRecoloursTheLanes() throws {
        let road = [DriveRoute.Point(lat: 30, lon: -97), .init(lat: 32, lon: -97)]
        let drives = [ActivityMapModel.Drive(id: "o", startedAt: .now, points: road, way: .out),
                      ActivityMapModel.Drive(id: "b", startedAt: .now, points: road.reversed(), way: .back)]
        let coordinator = ActivityMapRepresentable.Coordinator(drives: drives, charges: [], filter: .all, onHealth: { _ in })
        let server = URL(string: "https://rivolt.example")!
        coordinator.dark = false
        let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: false, server: server)), watch: coordinator, interactive: true)
        map.overrideUserInterfaceStyle = .light
        let casing = ActivityMapRepresentable.Coordinator.layerID("casing"), arrow = ActivityMapRepresentable.Coordinator.layerID("arrow") + "-out"
        func wait(_ done: () -> Bool) {
            let deadline = Date().addingTimeInterval(5)
            while !done(), Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        }
        wait { map.style?.layer(withIdentifier: casing) != nil }
        XCTAssertNotNil(map.style?.layer(withIdentifier: casing))
        XCTAssertTrue(Self.has(map.style?.image(forName: arrow), 0x04, 0x78, 0x57))
        for dark in [true, false] {
            coordinator.dark = dark
            coordinator.setStyle(try XCTUnwrap(MapStyle.json(dark: dark, server: server)), on: map)
            wait { map.style?.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives")) != nil && (map.style?.layer(withIdentifier: casing) == nil) == dark }
            XCTAssertEqual(map.style?.layer(withIdentifier: casing) == nil, dark, "halo, dark \(dark)")
            XCTAssertTrue(dark ? Self.has(map.style?.image(forName: arrow), 0x34, 0xD3, 0x99) : Self.has(map.style?.image(forName: arrow), 0x04, 0x78, 0x57), "colour, dark \(dark)")
        }
    }

    /// Whether the image has a pixel of this colour.
    private static func has(_ image: UIImage?, _ r: Int, _ g: Int, _ b: Int) -> Bool {
        guard let cg = image?.cgImage else { return false }
        var d = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        CGContext(data: &d, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)?.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        for i in stride(from: 0, to: d.count, by: 4) where d[i + 3] > 250 {
            let dr: Int = abs(Int(d[i]) - r)
            let dg: Int = abs(Int(d[i + 1]) - g)
            let db: Int = abs(Int(d[i + 2]) - b)
            if dr < 8, dg < 8, db < 8 { return true }
        }
        return false
    }

    /// A charge's mark on an arrow's spot: the arrow slides along the line, none is dropped.
    func testArrowsKeepClearOfAChargesMark() throws {
        let road = [DriveRoute.Point(lat: 30, lon: -97), .init(lat: 32, lon: -97)]
        let drives = [ActivityMapModel.Drive(id: "o", startedAt: .now, points: road, way: .out),
                      ActivityMapModel.Drive(id: "b", startedAt: .now, points: road.reversed(), way: .back)]
        let zoom = 9.0, plain = ActivityMapRepresentable.Coordinator.laid(drives, zoom: zoom).arrows
        let under = try XCTUnwrap(plain.first { $0.way == "out" })
        let charge = MapCharge(id: "c", startedAt: .now, lat: under.at.latitude, lon: under.at.longitude, maxPowerKW: 180, kind: "dcfc")
        let moved = ActivityMapRepresentable.Coordinator.laid(drives, zoom: zoom, charges: [charge]).arrows
        XCTAssertEqual(moved.count, plain.count)
        let world = 512 * pow(2, zoom)
        // North-south here: screen points from degrees of latitude, Mercator at about 31 N.
        let perDegree: Double = world / 360 / cos(charge.lat * Double.pi / 180)
        var gap = Double.infinity
        for arrow in moved where arrow.way == "out" {
            let apart: Double = abs(arrow.at.latitude - charge.lat)
            gap = min(gap, apart * perDegree)
        }
        let clear: CGFloat = ActivityMapRepresentable.fastBadge / 2 + WayLanes.map.arrowLong / 2
        XCTAssertGreaterThan(gap, Double(clear))
    }

    func testTheLanesAndArrowsAreTheWebsNumbers() throws {
        struct Numbers: Decodable { let line, casing, offset, arrowLong, arrowWide, rim, round: CGFloat }
        struct Pair: Decodable { let out, back: String }
        struct Colors: Decodable { let light, dark: Pair }
        struct Web: Decodable { let colors: Colors; let notch: CGFloat; let map, card: Numbers }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let web = try JSONDecoder().decode(Web.self, from: Data(contentsOf: root.appendingPathComponent("web/src/map/wayLook.json")))
        for (ours, theirs) in [(WayLanes.map, web.map), (WayLanes.card, web.card)] {
            XCTAssertEqual([ours.line, ours.casing, ours.offset, ours.arrowLong, ours.arrowWide, ours.rim, ours.round],
                           [theirs.line, theirs.casing, theirs.offset, theirs.arrowLong, theirs.arrowWide, theirs.rim, theirs.round])
        }
        XCTAssertEqual(WayLanes.notch, web.notch)
        func hex(_ c: Color, _ style: UIUserInterfaceStyle) -> String {
            var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
            UIColor(c).resolvedColor(with: UITraitCollection(userInterfaceStyle: style)).getRed(&r, green: &g, blue: &b, alpha: &a)
            return String(format: "#%02x%02x%02x", Int((r * 255).rounded()), Int((g * 255).rounded()), Int((b * 255).rounded()))
        }
        XCTAssertEqual([hex(Theme.tripLaneOut, .light), hex(Theme.tripLaneBack, .light)], [web.colors.light.out, web.colors.light.back])
        XCTAssertEqual([hex(Theme.tripLaneOut, .dark), hex(Theme.tripLaneBack, .dark)], [web.colors.dark.out, web.colors.dark.back])
        XCTAssertEqual([hex(try XCTUnwrap(TripReceiptCanvas.wayColor("out")), .light), hex(try XCTUnwrap(TripReceiptCanvas.wayColor("back")), .light)], [web.colors.light.out, web.colors.light.back])
    }

    /// The made-up trip of the pictures, in the trip page's own points (the web's test fixture).
    func testThePictureTripEndsOnItsPointsAndHasAnArrowOnTheEasternPart() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let trip = try JSONDecoder().decode([String: [[CGFloat]]].self, from: Data(contentsOf: root.appendingPathComponent("web/src/map/__fixtures__/ways-trip.json")))
        func points(_ key: String) -> [CGPoint] { (trip[key] ?? []).map { CGPoint(x: $0[0], y: $0[1]) } }
        for variant in ["same", "diff"] {
            let legs = [("out", points("d1")), ("out", points("d2")), ("back", points(variant + "4")), ("back", points(variant + "5"))]
            let lanes = WayLanes.lanes(legs.map { (way: $0.0, points: $0.1) }, look: WayLanes.map, taper: 28, join: 1)
            for (lane, end) in [(0, true), (1, false), (2, true), (3, false)] {
                let drawn = try XCTUnwrap(end ? lanes[lane].first : lanes[lane].last), stored = try XCTUnwrap(end ? legs[lane].1.first : legs[lane].1.last)
                XCTAssertLessThan(hypot(drawn.x - stored.x, drawn.y - stored.y), 0.1, "\(variant) lane \(lane)")
            }
            let east = legs.flatMap(\.1).map(\.x).max() ?? 0
            for way in ["out", "back"] {
                let arrows = WayLanes.arrowPlaces(zip(legs, lanes).filter { $0.0.0 == way }.map(\.1))
                XCTAssertEqual(arrows.count, 3)
                XCTAssertGreaterThan(arrows.map(\.at.x).max() ?? 0, east - 90, "\(variant) \(way)")
            }
        }
    }

    /// Smoothing, offset and hook removal are all in screen points, so zoomed in the lane stays on its road.
    func testZoomedInTheLanesStayOnTheirRoad() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let trip = try JSONDecoder().decode([String: [[CGFloat]]].self, from: Data(contentsOf: root.appendingPathComponent("web/src/map/__fixtures__/ways-trip.json")))
        func away(_ p: CGPoint, _ line: [CGPoint]) -> CGFloat {
            line.indices.map { i in
                let a = line[i], b = line[min(i + 1, line.count - 1)], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy
                let t = l2 > 0 ? max(0, min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0
                return hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
            }.min() ?? 0
        }
        // The lane's own offset on a corner (1.5 times it) and half the smoothing window.
        let few = WayLanes.map.offset * 1.5 + WayLanes.map.round / 2
        for zoom in [CGFloat(4), 16, 64] {
            let legs = ["d1", "d2", "same4", "same5"].enumerated().map { i, key in
                (way: i < 2 ? "out" : "back", points: (trip[key] ?? []).map { CGPoint(x: $0[0] * zoom, y: $0[1] * zoom) })
            }
            for (leg, drawn) in zip(legs, WayLanes.lanes(legs, look: WayLanes.map, taper: 28, join: 1)) {
                XCTAssertLessThan(drawn.map { away($0, leg.points) }.max() ?? 0, few, "zoom \(zoom)")
                XCTAssertLessThan(leg.points.map { away($0, drawn) }.max() ?? 0, few, "zoom \(zoom)")
            }
        }
    }

    func testTheRouteEndsAboveTheLegend() throws {
        let road = [DriveRoute.Point(lat: 30, lon: -97), .init(lat: 33, lon: -97)]
        let drives = [ActivityMapModel.Drive(id: "o", startedAt: .now, points: road, way: .out)]
        let coordinator = ActivityMapRepresentable.Coordinator(drives: drives, charges: [], filter: .all, onHealth: { _ in })
        let server = URL(string: "https://rivolt.example")!
        let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: false, server: server)), watch: coordinator, interactive: true)
        map.frame = CGRect(x: 0, y: 0, width: 360, height: 300)
        map.layoutIfNeeded()
        let deadline = Date().addingTimeInterval(5)
        while map.style?.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives")) == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        coordinator.cover(90, on: map)
        let south = map.convert(CLLocationCoordinate2D(latitude: 30, longitude: -97), toPointTo: map)
        XCTAssertLessThanOrEqual(south.y, 300 - 90, "the start of the way is above what covers the map's foot")
    }

    func testAnArrowPointsAlongTheWayNotAlongAZigzag() throws {
        // North up the screen, with a sideways kink where the arrow lands.
        let road = [CGPoint(x: 0, y: 1000), CGPoint(x: 0, y: 505), CGPoint(x: 30, y: 500), CGPoint(x: 0, y: 495), CGPoint(x: 0, y: 0)]
        let arrow = try XCTUnwrap(WayLanes.arrowPlaces([road], at: [0.5]).first)
        XCTAssertEqual(arrow.angle, -.pi / 2, accuracy: 0.35)
    }

    func testTheTwoWaysArrowsAreNeverSideBySide() {
        let road = [CGPoint(x: 0, y: 0), CGPoint(x: 1200, y: 0)]
        let out = WayLanes.arrowPlaces([road]), back = WayLanes.arrowPlaces([road.reversed()])
        XCTAssertFalse(out.isEmpty || back.isEmpty)
        // The closest pair is a tenth of the way apart: 120 here.
        for p in out { for q in back { XCTAssertGreaterThan(abs(p.at.x - q.at.x), 100) } }
    }

    func testTheMapDrawsTheMonthAndFitsWhatTheFilterShows() throws {
        let d1 = try decode(MapDrive.self, drive("d1", "2026-10-03T10:00:00Z"))
        let drives = [ActivityMapModel.Drive(id: d1.id, startedAt: d1.startedAt, points: d1.points)]
        let charges = [try decode(MapCharge.self, charge("c1", "2026-10-04T10:00:00Z", kw: 150, kind: "dcfc", lat: 30.2672))]
        let server = URL(string: "https://rivolt.example")!
        let coordinator = ActivityMapRepresentable.Coordinator(drives: drives, charges: charges, filter: .all, onHealth: { _ in })
        let map = MLNMapView.displayOnly(styleJSON: try XCTUnwrap(MapStyle.json(dark: false, server: server)), watch: coordinator, interactive: true)
        XCTAssertTrue(map.isScrollEnabled && map.isZoomEnabled)
        XCTAssertFalse(map.isRotateEnabled || map.isPitchEnabled)
        let deadline = Date().addingTimeInterval(5)
        while map.style == nil, Date() < deadline { RunLoop.main.run(until: Date().addingTimeInterval(0.05)) }
        let style = try XCTUnwrap(map.style)
        for name in ["drives", "ends", "charges"] {
            XCTAssertNotNil(style.source(withIdentifier: ActivityMapRepresentable.Coordinator.layerID(name)), name)
        }
        map.frame = CGRect(x: 0, y: 0, width: 360, height: 480)
        map.layoutIfNeeded()
        // Dallas and Austin both in view, not the world.
        XCTAssertGreaterThan(map.zoomLevel, 4)
        XCTAssertEqual(map.centerCoordinate.latitude, 31.5, accuracy: 0.5)
        // Drives only: the charge layers hide and the camera comes to the drive.
        coordinator.update(drives: drives, charges: charges, filter: .drives, on: map)
        XCTAssertEqual(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("charge-0"))?.isVisible, false)
        XCTAssertEqual(style.layer(withIdentifier: ActivityMapRepresentable.Coordinator.layerID("drives"))?.isVisible, true)
        XCTAssertEqual(map.centerCoordinate.latitude, 32.78, accuracy: 0.05)
        XCTAssertLessThanOrEqual(map.zoomLevel, ActivityMapRepresentable.maxFitZoom + 0.01)
    }
}

private extension MapCharge {
    /// A copy at another longitude (a fix at 0,0 for the no-fix case).
    func withLon(_ lon: Double) -> MapCharge {
        let json = #"{"ID":"\#(id)","StartedAt":"\#(ISO8601DateFormatter().string(from: startedAt))","Lat":\#(lat),"Lon":\#(lon),"MaxPowerKW":\#(maxPowerKW ?? 0)}"#
        return try! JSON.decoder().decode(MapCharge.self, from: Data(json.utf8))
    }
}
