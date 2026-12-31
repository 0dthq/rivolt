import SwiftUI
import CoreLocation
import UIKit
import XCTest
@testable import Rivolt

/// The receipts' basemap: the style carries no labels, the camera frames the route with room round it and never closer than
/// zoom 12, and the painter lays the picture under the line.
final class ShareBasemapTests: XCTestCase {
    private let server = URL(string: "https://rivolt.example")!

    private func path(_ pts: [(Double, Double)]) -> [DriveRoute.Point] { pts.map { DriveRoute.Point(lat: $0.0, lon: $0.1) } }

    /// A made-up winding line, nowhere real.
    private func winding(_ n: Int, span: Double) -> [DriveRoute.Point] {
        (0...n).map { i in
            let t = Double(i) / Double(n)
            return DriveRoute.Point(lat: 10 + t * span + span / 8 * sin(t * 9), lon: 20 + t * span * 1.7 + span / 6 * cos(t * 7))
        }
    }

    func testTheStyleHasNoLabelsGlyphsOrSprite() throws {
        let json = try XCTUnwrap(ShareBasemap.style(server: server), "the bundled style is missing")
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        let layers = try XCTUnwrap(root["layers"] as? [[String: Any]])
        XCTAssertFalse(layers.isEmpty)
        XCTAssertTrue(layers.allSatisfy { ($0["type"] as? String) != "symbol" }, "a symbol layer draws a label")
        XCTAssertNil(root["glyphs"])
        XCTAssertNil(root["sprite"])
        let sources = try XCTUnwrap(root["sources"] as? [String: Any])
        XCTAssertEqual(Array(sources.keys), ["protomaps"])
        let urls = MapStyle.urls(in: json)
        XCTAssertEqual(urls.count, 1, "\(urls)")
        for u in urls { XCTAssertTrue(MapStyle.isAllowed(u, server: server), u) }
        XCTAssertFalse(json.contains(MapStyle.serverPlaceholder))
    }

    /// With places on, the map names states and larger cities as the website's does, in the paper's colours; nothing else is labelled.
    func testWithPlacesOnTheStyleNamesStatesAndCitiesOnly() throws {
        let json = try XCTUnwrap(ShareBasemap.style(server: server, light: true, names: true))
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        let named = try XCTUnwrap(root["layers"] as? [[String: Any]]).filter { ($0["type"] as? String) == "symbol" }
        XCTAssertEqual(named.map { $0["id"] as? String }, ["places_locality", "places_region"], "a state's name gets its room first")
        XCTAssertEqual(named.map { ($0["paint"] as? [String: Any])?["text-color"] as? String }, ["#1F2937", "#6B7280"])
        XCTAssertEqual(named.map { ($0["layout"] as? [String: Any])?["text-size"] as? Int }, [31, 24])
        XCTAssertNotNil(root["glyphs"], "no glyphs, no names")
        XCTAssertNil(root["sprite"])
        for u in MapStyle.urls(in: json) { XCTAssertTrue(MapStyle.isAllowed(u, server: server), u) }
    }

    /// The credit's box is as wide as its words and their margin, as on the website, not a fixed stretch of the map.
    @MainActor
    func testTheCreditsBoxFitsItsText() throws {
        Theme.registerFonts()
        let size = TripReceiptCanvas.mapSize
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: size, format: format).image { c in
            UIColor.black.setFill()
            c.fill(CGRect(origin: .zero, size: size))
        }
        var pic = ShareBasemap.Picture(image: image, lines: [], size: size)
        pic.light = true
        let view = Canvas { ctx, _ in
            MoneyShareCardCanvas.drawBasemap(ctx, pic, x: 0, y: 0, w: size.width, h: size.height)
        }.frame(width: size.width, height: size.height)
        let r = ImageRenderer(content: view)
        r.scale = 1
        let cg = try XCTUnwrap(r.cgImage)
        var px = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        // Along the box's lower edge, below the letters, clear of the rounded corner.
        let row = cg.height - 3
        let ground = (0..<cg.width).filter { x in let i = (row * cg.width + x) * 4; return px[i] > 200 && px[i + 1] > 200 }
        let box = size.width - CGFloat(try XCTUnwrap(ground.first))
        let words = ("© OpenStreetMap" as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: 22)]).width
        XCTAssertEqual(box, words + 24, accuracy: 4)
    }

    func testTheCameraKeepsTenPercentRoundTheRouteAndNeverGoesPastZoom12() throws {
        // A long drive: every point sits inside the padded box, whatever height of band the card leaves (down to the shortest it draws).
        let long = winding(120, span: 0.6)
        for height in [300.0, 220.0, 120.0] {
            try checkPadding(long, size: CGSize(width: TripReceiptCanvas.mapSize.width, height: height))
        }
        let size = CGSize(width: TripReceiptCanvas.mapSize.width, height: 300)
        // A short drive (a few hundred metres): capped at 12, so the map stays a street grid.
        let short = try XCTUnwrap(ShareBasemap.frame([path([(10, 20), (10.002, 20.003)])], size: size))
        XCTAssertEqual(short.zoom, ShareBasemap.maxZoom)
        // One point (a degenerate segment) is not a crash.
        XCTAssertEqual(try XCTUnwrap(ShareBasemap.frame([path([(10, 20), (10, 20)])], size: size)).zoom, ShareBasemap.maxZoom)
        XCTAssertNil(ShareBasemap.frame([], size: size))
    }

    private func checkPadding(_ long: [DriveRoute.Point], size: CGSize) throws {
        let f = try XCTUnwrap(ShareBasemap.frame([long], size: size))
        XCTAssertLessThan(f.zoom, ShareBasemap.maxZoom)
        let world = 512 * pow(2, f.zoom)
        func px(_ p: DriveRoute.Point) -> CGPoint {
            func mx(_ lon: Double) -> Double { lon / 360 + 0.5 }
            func my(_ lat: Double) -> Double { 0.5 - log(tan(.pi / 4 + lat * .pi / 360)) / (2 * .pi) }
            return CGPoint(x: size.width / 2 + (mx(p.lon) - mx(f.center.longitude)) * world, y: size.height / 2 + (my(p.lat) - my(f.center.latitude)) * world)
        }
        for p in long {
            let q = px(p)
            XCTAssertGreaterThanOrEqual(q.x, size.width * 0.1 - 0.5)
            XCTAssertLessThanOrEqual(q.x, size.width * 0.9 + 0.5)
            XCTAssertGreaterThanOrEqual(q.y, size.height * 0.1 - 0.5)
            XCTAssertLessThanOrEqual(q.y, size.height * 0.9 + 0.5)
        }
    }

    /// On the light map the two ways are drawn in exactly the legend's colours.
    @MainActor
    func testTheCardsLanesAreTheLegendsColours() throws {
        Theme.registerFonts()
        let size = TripReceiptCanvas.mapSize
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let image = UIGraphicsImageRenderer(size: size, format: format).image { c in
            UIColor.white.setFill()
            c.fill(CGRect(origin: .zero, size: size))
        }
        let line = [CGPoint(x: 100, y: 280), CGPoint(x: 800, y: 280)]
        var pic = ShareBasemap.Picture(image: image, lines: [line, line.reversed()], size: size)
        pic.light = true
        let view = Canvas { ctx, _ in
            MoneyShareCardCanvas.drawBasemap(ctx, pic, ways: ["out", "back"], x: 0, y: 0, w: size.width, h: size.height)
        }.frame(width: size.width, height: size.height)
        let r = ImageRenderer(content: view)
        r.scale = 1
        let cg = try XCTUnwrap(r.cgImage)
        var px = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        let ctx = try XCTUnwrap(CGContext(data: &px, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                                          space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        // Down the middle column: the lane below the road goes out, the one above comes back.
        let column = (0..<cg.height).map { y -> [Int] in let i = (y * cg.width + 300) * 4; return [Int(px[i]), Int(px[i + 1]), Int(px[i + 2])] }
        func drawn(_ rgb: [Int]) -> Bool { column.contains { zip($0, rgb).allSatisfy { abs($0 - $1) <= 6 } } }
        XCTAssertTrue(drawn([0x04, 0x78, 0x57]), "the way there, as in the legend")
        XCTAssertTrue(drawn([0x25, 0x63, 0xEB]), "the way back, as in the legend")
    }

    /// Real tiles from a server's public tile archive (not part of the suite unless SHARE_BASEMAP_DUMP names a directory and
    /// SHARE_BASEMAP_SERVER the server): the exported cards are the ones reviewed.
    @MainActor
    func testRealTilesRenderUnderTheLine() async throws {
        guard let dir = ProcessInfo.processInfo.environment["SHARE_BASEMAP_DUMP"], !dir.isEmpty,
              let host = ProcessInfo.processInfo.environment["SHARE_BASEMAP_SERVER"], let real = URL(string: host) else {
            throw XCTSkip("SHARE_BASEMAP_DUMP not set")
        }
        Theme.registerFonts()
        // Made-up lines over a real area of the map (the Front Range), in two stretches so the gap shows; none is a real drive.
        func bend(_ i: Int) -> (Double, Double) {
            let t = Double(i) / 120
            let lat: Double = 39.2 + t * 0.9 + 0.05 * sin(t * 9)
            let lon: Double = -105.2 + t * 0.8 + 0.06 * cos(t * 7)
            return (lat, lon)
        }
        func short(_ i: Int) -> (Double, Double) {
            let k = Double(i)
            let lat: Double = 39.74 + k * 0.00018
            let lon: Double = -104.99 + k * 0.00026 + 0.0004 * sin(k / 5)
            return (lat, lon)
        }
        let cases: [(String, [String])] = [
            ("short", [Self.encode6((0...40).map(short))]),
            ("long", [Self.encode6((0...120).map(bend))]),
            ("gap", [Self.encode6((0...50).map(bend)), Self.encode6((70...120).map(bend))]),
        ]
        try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        for (name, segs) in cases {
            let size = TripReceiptCanvas.mapSize
            let pic = await ShareBasemap.render(segments: segs, width: Double(size.width), height: Double(size.height), server: real, token: nil, light: true)
            XCTAssertNotNil(pic, name)
            XCTAssertEqual(pic?.lines.count, segs.count, "each segment stays its own line")
            let png = try XCTUnwrap(pic?.image.pngData())
            try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("ios-share-basemap-\(name).png"))
        }
        // A server that cannot be reached: no picture, so the card keeps the plain line.
        let none = await ShareBasemap.render(segments: cases[1].1, width: 920, height: 300, server: URL(string: "http://127.0.0.1:9")!, token: nil)
        XCTAssertNil(none)
    }

    private static func encode6(_ pts: [(Double, Double)]) -> String {
        var out = "", pl = 0, pn = 0
        func put(_ v: Int) {
            var x = v < 0 ? ~(v << 1) : v << 1
            while x >= 0x20 { out.append(Character(UnicodeScalar(UInt8((0x20 | (x & 0x1f)) + 63)))); x >>= 5 }
            out.append(Character(UnicodeScalar(UInt8(x + 63))))
        }
        for (a, o) in pts {
            let la = Int((a * 1e6).rounded()), lo = Int((o * 1e6).rounded())
            put(la - pl); put(lo - pn); pl = la; pn = lo
        }
        return out
    }
}
