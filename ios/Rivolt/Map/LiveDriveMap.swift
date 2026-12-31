import MapLibre
import SwiftUI

/// The drive in progress on our own map (design_preview key ios_live_v2), as the web's Live map draws it: the way driven so far, the truck at
/// its latest fix, and, with navigation, the planned route and the destination's pin. A picture that reframes as the drive grows, so the
/// page scrolls over it; a tap opens it full screen, to zoom and move.
struct LiveDriveMap: View {
    let trail: [DriveRoute.Point]
    let destination: LiveDestination?
    let nearEnd: Bool
    var height: CGFloat = 320

    @Environment(AppState.self) private var state
    @Environment(\.colorScheme) private var scheme
    @State private var health = MapHealth.ok
    @State private var prepared = false

    /// What the camera keeps in view: the way driven; with a destination its route and pin too, and near the end the way ahead alone.
    static func framed(trail: [DriveRoute.Point], route: [DriveRoute.Point], pin: DriveRoute.Point?, nearEnd: Bool) -> [DriveRoute.Point] {
        guard let pin else { return trail }
        return (nearEnd ? Array(trail.suffix(1)) : trail) + route + [pin]
    }

    var body: some View {
        ZStack {
            if health == .failed {
                MapMessage(text: "Map unavailable.")
            } else if prepared, let style = MapStyle.json(dark: scheme == .dark, server: state.mapServer) {
                LiveDriveMapView(styleJSON: style, trail: trail, destination: destination, nearEnd: nearEnd, onHealth: { health = $0 })
                    .allowsHitTesting(false)
                    .accessibilityElement()
                    .accessibilityLabel(destination.map { "Map of this drive so far and the route to \($0.name)" } ?? "Map of this drive so far")
                    .overlay(alignment: .bottomTrailing) { MapAttribution() }
                    .overlay { if health == .noTiles { MapUnavailableOverlay() } }
            } else {
                ProgressView()
            }
        }
        .frame(maxWidth: .infinity)
        .frame(height: height)
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusCard, style: .continuous))
        .opensFullScreenMap(enabled: prepared && health == .ok, title: "This drive", recenterLabel: "Recenter on the drive") { recenter in
            if let style = MapStyle.json(dark: scheme == .dark, server: state.mapServer) {
                LiveDriveMapView(styleJSON: style, trail: trail, destination: destination, nearEnd: nearEnd, interactive: true, recenter: recenter, onHealth: { _ in })
                    .accessibilityElement()
                    .accessibilityLabel("Map of this drive, full screen")
                    .accessibilityHint("Pinch to zoom, drag to move")
                    .overlay(alignment: .bottomTrailing) { MapAttribution() }
            }
        }
        .accessibilityIdentifier("live-drive-map")
        .task {
            MapNetwork.prepare(server: state.mapServer, token: state.mapToken)
            prepared = true
        }
    }
}

private struct LiveDriveMapView: UIViewRepresentable {
    let styleJSON: String
    let trail: [DriveRoute.Point]
    let destination: LiveDestination?
    let nearEnd: Bool
    /// Full screen: pinch, pan and double-tap; the camera stays where the person put it until Recenter.
    var interactive = false
    var recenter = 0
    var onHealth: (MapHealth) -> Void

    static let sourceID = "rivolt-live-drive"

    struct Drawn: Equatable {
        var trail: [DriveRoute.Point]
        var destination: LiveDestination?
        var nearEnd: Bool
    }

    private var drawn: Drawn { Drawn(trail: trail, destination: destination, nearEnd: nearEnd) }

    func makeCoordinator() -> Coordinator { Coordinator(drawn: drawn, interactive: interactive, recenter: recenter, onHealth: onHealth) }

    func makeUIView(context: Context) -> MLNMapView {
        let map = MLNMapView.displayOnly(styleJSON: styleJSON, watch: context.coordinator, interactive: interactive)
        if !interactive { map.maximumZoomLevel = 16 }
        return map
    }

    func updateUIView(_ map: MLNMapView, context: Context) {
        context.coordinator.setStyle(styleJSON, on: map)
        context.coordinator.update(drawn, recenter: recenter, on: map)
    }

    final class Coordinator: MapLoadWatch {
        private var drawn: Drawn
        private var sources: [String: MLNShapeSource] = [:]
        private let interactive: Bool
        private var recenter: Int
        private var fitted = false

        init(drawn: Drawn, interactive: Bool, recenter: Int, onHealth: @escaping (MapHealth) -> Void) {
            self.drawn = drawn
            self.interactive = interactive
            self.recenter = recenter
            super.init(onHealth: onHealth)
        }

        override func styleLoaded(_ map: MLNMapView, _ style: MLNStyle) {
            MapLoadWatch.clear(style, prefix: LiveDriveMapView.sourceID)
            sources = [:]
            for name in ["route", "trail", "pin", "truck"] {
                let s = MLNShapeSource(identifier: "\(LiveDriveMapView.sourceID)-\(name)", shape: nil, options: nil)
                style.addSource(s)
                sources[name] = s
            }
            // The planned route faint under the way driven.
            for (id, source, color, width, opacity) in [("route", "route", Theme.routeLine, 4.0, 0.4), ("glow", "trail", Theme.routeGlow, 9.0, 0.18), ("line", "trail", Theme.routeLine, 3.0, 0.95)] {
                guard let s = sources[source] else { continue }
                let l = MLNLineStyleLayer(identifier: "\(LiveDriveMapView.sourceID)-\(id)-layer", source: s)
                l.lineColor = NSExpression(forConstantValue: UIColor(color))
                l.lineWidth = NSExpression(forConstantValue: width)
                l.lineOpacity = NSExpression(forConstantValue: opacity)
                l.lineCap = NSExpression(forConstantValue: "round")
                l.lineJoin = NSExpression(forConstantValue: "round")
                style.addLayer(l)
            }
            // The web's two pins: the destination #f43f5e, the truck #38bdf8.
            for (name, color) in [("pin", UIColor(red: 0.96, green: 0.25, blue: 0.37, alpha: 1)), ("truck", UIColor(red: 0.22, green: 0.74, blue: 0.97, alpha: 1))] {
                guard let s = sources[name] else { continue }
                let dot = MLNCircleStyleLayer(identifier: "\(LiveDriveMapView.sourceID)-\(name)-layer", source: s)
                dot.circleColor = NSExpression(forConstantValue: color)
                dot.circleRadius = NSExpression(forConstantValue: 7)
                dot.circleStrokeColor = NSExpression(forConstantValue: UIColor(red: 0.04, green: 0.04, blue: 0.04, alpha: 1))
                dot.circleStrokeWidth = NSExpression(forConstantValue: 2)
                style.addLayer(dot)
            }
            draw()
            fit(map)
        }

        func update(_ next: Drawn, recenter asked: Int, on map: MLNMapView) {
            let again = asked != recenter
            recenter = asked
            guard next != drawn || again else { return }
            drawn = next
            draw()
            if again || !interactive || !fitted { fit(map) }
        }

        override func resized(_ map: MLNMapView) {
            if !interactive || !fitted { fit(map) }
        }

        private var pin: DriveRoute.Point? {
            drawn.destination.map { DriveRoute.Point(lat: $0.lat, lon: $0.lon) }
        }

        private func coordinates(_ points: [DriveRoute.Point]) -> [CLLocationCoordinate2D] {
            points.map { CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon) }
        }

        private func draw() {
            func line(_ points: [DriveRoute.Point]) -> MLNShape? {
                var c = coordinates(points)
                return c.count >= 2 ? MLNPolylineFeature(coordinates: &c, count: UInt(c.count)) : nil
            }
            func dot(_ p: DriveRoute.Point?) -> MLNShape? {
                p.map {
                    let f = MLNPointFeature()
                    f.coordinate = CLLocationCoordinate2D(latitude: $0.lat, longitude: $0.lon)
                    return f
                }
            }
            sources["route"]?.shape = line(drawn.destination?.routePoints ?? [])
            sources["trail"]?.shape = line(drawn.trail)
            sources["pin"]?.shape = dot(pin)
            sources["truck"]?.shape = dot(drawn.trail.last)
        }

        /// MapLibre ignores a camera set before the view has a size.
        private func fit(_ map: MLNMapView) {
            guard map.bounds.width > 0, map.bounds.height > 0 else { return }
            fitted = true
            var coords = coordinates(LiveDriveMap.framed(trail: drawn.trail, route: drawn.destination?.routePoints ?? [], pin: pin, nearEnd: drawn.nearEnd))
            if coords.count >= 2 {
                map.setVisibleCoordinates(&coords, count: UInt(coords.count), edgePadding: UIEdgeInsets(top: 32, left: 32, bottom: 32, right: 32), animated: false)
                // The first minute of a drive is a few metres: full screen must not open on them (pinching still goes closer).
                if map.zoomLevel > 16 { map.setZoomLevel(16, animated: false) }
            } else if let one = coords.first {
                map.setCenter(one, zoomLevel: 15, animated: false)
            }
        }
    }
}
