import CoreLocation
import Foundation
import MapLibre
import UIKit

/// The basemap under a receipt's route (the web's shareBasemap.ts): the area the drive went through, drawn by MapLibre's
/// snapshotter from our own tile archive and laid under the line by the card painter. The style is the app's basemap of the paper's
/// theme with no sprite and no symbol layer (so no labels at any zoom, and no glyphs); with places named on the card, the names of
/// states and larger cities are drawn too, and the route is then part of the picture, under them. The only request is the server's
/// tile archive (the glyphs are the app's own). The route is
/// the server's trimmed postcard route (both ends and the saved home already cut off), so the map shows no more than the line did.
/// The map is framed to the segments with at least 10% padding and never past zoom 12, with no marker, pin, scale or compass, and
/// the result is pixels only: coordinates leave this file only as the line's pixel positions in the picture. Never MKMapSnapshotter
/// (Apple's maps would be a second place that sees the area).
enum ShareBasemap {
    static let maxZoom = 12.0
    static let pad = 0.1
    /// MapLibre's world is 512 points wide at zoom 0.
    private static let tile = 512.0
    private static let timeoutSeconds = 15.0

    /// The map picture, with the segments projected into its point space (each kept apart, so a cut-off stretch is never joined).
    struct Picture {
        let image: UIImage
        let lines: [[CGPoint]]
        let size: CGSize
        /// The light map, under a card on light paper.
        var light = false
        /// The route's lines are already in the picture, under the names.
        var routed = false
        /// The picture carries a state's or a city's name: open country has neither, whatever was asked for.
        var named = false
    }

    /// What the route under the names is made of: each segment's points as drawn (lanes already apart) and way, and the picture's
    /// edge, so names are never cut by it.
    struct Route {
        var lines: [[DriveRoute.Point]]
        var ways: [String]
        var edge: [DriveRoute.Point]
    }

    /// The card's map style: the app's dark basemap for the receipt's dark paper, or its light one for the light paper. Without
    /// `names` every symbol layer is dropped and the glyph and sprite URLs with them; with them, states and larger cities stay, drawn
    /// large enough for a card that is mostly seen small (the web's paperBasemapStyle). Nil when the bundled style is missing.
    static func style(server: URL, light: Bool = false, names: Bool = false, route: Route? = nil, bundle: Bundle = .main) -> String? {
        guard let raw = MapStyle.json(dark: !light, server: server, bundle: bundle),
              var root = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any],
              let base = root["layers"] as? [[String: Any]] else { return nil }
        var layers = base.filter { ($0["type"] as? String) != "symbol" }
        func ink(_ p: ThemeTokens.Pair) -> String { String(format: "#%06X", (light ? p.light : p.dark).hex) }
        // The app's own maps name no towns, so the card's layer is written here, with the web's filter: the larger ones only.
        let towns: [String: Any] = ["id": "places_locality", "type": "symbol", "source": "protomaps", "source-layer": "places",
                                    "filter": ["all", ["==", ["get", "kind"], "locality"], [">=", ["to-number", ["get", "population_rank"], 0], 9]],
                                    "layout": ["symbol-sort-key": ["get", "sort_key"], "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]]]]
        // A state's name after a city's: the last layer gets its room first.
        let looks: [(id: String, size: Int, color: ThemeTokens.Pair)] = [("places_locality", 31, ThemeTokens.receiptMapCity), ("places_region", 24, ThemeTokens.receiptMapState)]
        let labels: [[String: Any]] = names ? looks.compactMap { look in
            guard var l = base.first(where: { $0["id"] as? String == look.id }) ?? (look.id == "places_locality" ? towns : nil) else { return nil }
            var layout = l["layout"] as? [String: Any] ?? [:], paint = l["paint"] as? [String: Any] ?? [:]
            layout["icon-image"] = nil
            layout["text-size"] = look.size
            layout["text-font"] = ["Noto Sans Medium"]
            layout["text-padding"] = 10
            if look.id == "places_region" {
                layout["text-field"] = ["coalesce", ["get", "name:en"], ["get", "name"]]
                layout["text-letter-spacing"] = 0.08
                layout["text-variable-anchor"] = ["center", "top", "bottom", "left", "right"]
            } else {
                layout["text-variable-anchor"] = ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right"]
                layout["text-radial-offset"] = 0.8
            }
            paint["text-color"] = ink(look.color)
            paint["text-halo-color"] = ink(ThemeTokens.receiptMapHalo)
            paint["text-halo-width"] = 4
            l["layout"] = layout
            l["paint"] = paint
            return l
        } : []
        if let route, var sources = root["sources"] as? [String: Any] {
            func line(_ points: [DriveRoute.Point], _ way: String) -> [String: Any] {
                ["type": "Feature", "properties": ["way": way], "geometry": ["type": "LineString", "coordinates": points.map { [$0.lon, $0.lat] }]]
            }
            // On a there and back, a drive that is neither way lies grey under the two lanes.
            let order = route.lines.indices.sorted { a, b in (route.ways.indices.contains(a) && !route.ways[a].isEmpty ? 1 : 0, a) < (route.ways.indices.contains(b) && !route.ways[b].isEmpty ? 1 : 0, b) }
            let features = order.map { line(route.lines[$0], route.ways.indices.contains($0) ? route.ways[$0] : "") }
            sources["route"] = ["type": "geojson", "data": ["type": "FeatureCollection", "features": features]]
            sources["edge"] = ["type": "geojson", "data": line(route.edge, "")]
            root["sources"] = sources
            let two = !route.ways.isEmpty
            let color: Any = two ? ["match", ["get", "way"], "back", ink(ThemeTokens.receiptWayBack), "out", ink(ThemeTokens.receiptWayOut), "#6B7280"] as [Any] : ink(ThemeTokens.receiptWayOut)
            func stroke(_ id: String, _ color: Any, _ width: CGFloat) -> [String: Any] {
                ["id": id, "type": "line", "source": "route", "layout": ["line-cap": "round", "line-join": "round"], "paint": ["line-color": color, "line-width": width]]
            }
            layers.append(stroke("route-casing", ink(ThemeTokens.receiptMapCasing), two ? WayLanes.card.casing : 13))
            layers.append(stroke("route", color, two ? WayLanes.card.line : 7))
        }
        layers += labels
        // Unseen letters along the route and round the edge take their room before any name does, so names keep off the line and are
        // never cut by the edge.
        if route != nil && names {
            for source in ["route", "edge"] {
                layers.append(["id": "\(source)-room", "type": "symbol", "source": source,
                               "layout": ["symbol-placement": "line", "symbol-spacing": 14, "text-field": "o", "text-font": ["Noto Sans Medium"], "text-size": 10, "text-padding": 0, "text-allow-overlap": true],
                               "paint": ["text-opacity": 0]])
            }
        }
        root["layers"] = layers
        if !names { root["glyphs"] = nil }
        root["sprite"] = nil
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.withoutEscapingSlashes]) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    /// The camera that fits every path into `size` with `pad` on each side, never past `maxZoom` (Web Mercator, as the map is).
    static func frame(_ paths: [[DriveRoute.Point]], size: CGSize) -> (center: CLLocationCoordinate2D, zoom: Double)? {
        let all = paths.flatMap { $0 }
        guard !all.isEmpty else { return nil }
        func mx(_ lon: Double) -> Double { lon / 360 + 0.5 }
        func my(_ lat: Double) -> Double { 0.5 - log(tan(.pi / 4 + lat * .pi / 360)) / (2 * .pi) }
        let xs = all.map { mx($0.lon) }, ys = all.map { my($0.lat) }
        let (x0, x1, y0, y1) = (xs.min()!, xs.max()!, ys.min()!, ys.max()!)
        let fit = 1 - 2 * pad
        let z = min(log2(size.width * fit / (tile * max(x1 - x0, 1e-12))), log2(size.height * fit / (tile * max(y1 - y0, 1e-12))))
        let cy = (y0 + y1) / 2
        let lat = atan(sinh(.pi * (1 - 2 * cy))) * 180 / .pi
        return (CLLocationCoordinate2D(latitude: lat, longitude: ((x0 + x1) / 2 - 0.5) * 360), min(maxZoom, max(0, z)))
    }

    /// The picture for the postcard `segments`, or nil when it can't be drawn (no bundled style, a tile read that failed, no answer in
    /// time): the card then carries the plain line. With `names` the route is drawn in the picture, its lanes by `ways`, under them.
    @MainActor
    static func render(segments: [String], width: Double, height: Double, server: URL, token: String?, light: Bool = false,
                       names: Bool = false, ways: [String] = []) async -> Picture? {
        let size = CGSize(width: width, height: height)
        let decoded = segments.map { DriveRoute.decode($0, precision: 6) }
        let paths = decoded.filter { $0.count >= 2 }
        // A segment too short to draw goes together with its way.
        let tags = zip(decoded, ways).filter { $0.0.count >= 2 }.map(\.1)
        guard let frame = frame(paths, size: size) else { return nil }
        let route = names ? route(paths, ways: tags, center: frame.center, zoom: frame.zoom, size: size) : nil
        guard let style = style(server: server, light: light, names: names, route: route) else { return nil }
        MapNetwork.prepare(server: server, token: token)
        guard let snapshot = await snapshot(style, center: frame.center, zoom: frame.zoom, size: size) else { return nil }
        let lines = paths.map { $0.map { snapshot.point(for: CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon)) } }
        var picture = Picture(image: snapshot.image, lines: lines, size: size, light: light, routed: names)
        // The snapshot can't be asked what it placed: it carries a name when it differs from the same map without the names.
        if names, let bare = Self.style(server: server, light: light, route: route),
           let without = await Self.snapshot(bare, center: frame.center, zoom: frame.zoom, size: size) {
            picture.named = without.image.cgImage?.dataProvider?.data as Data? != snapshot.image.cgImage?.dataProvider?.data as Data?
        }
        return picture
    }

    /// The route as the picture draws it: the lanes set apart in the picture's points (Web Mercator, as the map is) and put back.
    static func route(_ paths: [[DriveRoute.Point]], ways: [String], center: CLLocationCoordinate2D, zoom: Double, size: CGSize) -> Route {
        let world = tile * pow(2, zoom)
        func mx(_ lon: Double) -> Double { lon / 360 + 0.5 }
        func my(_ lat: Double) -> Double { 0.5 - log(tan(.pi / 4 + lat * .pi / 360)) / (2 * .pi) }
        let cx = mx(center.longitude), cy = my(center.latitude)
        func point(_ p: DriveRoute.Point) -> CGPoint { CGPoint(x: size.width / 2 + (mx(p.lon) - cx) * world, y: size.height / 2 + (my(p.lat) - cy) * world) }
        func place(_ q: CGPoint) -> DriveRoute.Point {
            let x = cx + (q.x - size.width / 2) / world, y = cy + (q.y - size.height / 2) / world
            return DriveRoute.Point(lat: atan(sinh(.pi * (1 - 2 * y))) * 180 / .pi, lon: (x - 0.5) * 360)
        }
        let laid = ways.isEmpty ? paths : WayLanes.cardLanes(paths.map { $0.map(point) }, tags: ways).map { $0.map(place) }
        let edge = [CGPoint.zero, CGPoint(x: size.width, y: 0), CGPoint(x: size.width, y: size.height), CGPoint(x: 0, y: size.height), .zero].map(place)
        return Route(lines: laid, ways: ways, edge: edge)
    }

    @MainActor
    private static func snapshot(_ style: String, center: CLLocationCoordinate2D, zoom: Double, size: CGSize) async -> MLNMapSnapshot? {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("share-basemap-\(UUID().uuidString).json")
        guard (try? Data(style.utf8).write(to: file, options: [.atomic, .completeFileProtection])) != nil else { return nil }
        defer { try? FileManager.default.removeItem(at: file) }

        let options = MLNMapSnapshotOptions(styleURL: file, camera: MLNMapCamera(lookingAtCenter: center, altitude: 1, pitch: 0, heading: 0), size: size)
        options.zoomLevel = zoom
        options.scale = 2
        options.showsLogo = false
        options.showsAttribution = false
        let snapshotter = MLNMapSnapshotter(options: options)
        return await withCheckedContinuation { cont in
            let once = Once(cont)
            snapshotter.start(with: .main) { snap, _ in once.resume(snap) }
            DispatchQueue.main.asyncAfter(deadline: .now() + timeoutSeconds) {
                snapshotter.cancel()
                once.resume(nil)
            }
        }
    }

    /// Resumes a continuation once, whichever of the snapshot and the timeout comes first.
    private final class Once: @unchecked Sendable {
        private let lock = NSLock()
        private var cont: CheckedContinuation<MLNMapSnapshot?, Never>?
        init(_ cont: CheckedContinuation<MLNMapSnapshot?, Never>) { self.cont = cont }
        func resume(_ snap: MLNMapSnapshot?) {
            lock.lock()
            let c = cont
            cont = nil
            lock.unlock()
            c?.resume(returning: snap)
        }
    }
}
