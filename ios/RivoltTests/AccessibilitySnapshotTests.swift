import SwiftUI
import XCTest
@testable import Rivolt

/// A part of a screen drawn at normal text size, light and dark, to check by eye.
@MainActor
final class AccessibilitySnapshotTests: XCTestCase {
    private func render(_ name: String, _ content: some View) throws {
        Theme.registerFonts()
        for scheme in [ColorScheme.light, .dark] {
            let renderer = ImageRenderer(content: content.environment(\.colorScheme, scheme).environment(\.dynamicTypeSize, .large).fixedSize(horizontal: false, vertical: true))
            renderer.scale = 1
            let image = try XCTUnwrap(renderer.uiImage, "\(name) did not render")
            // 194 pt for the charge graph: its 104 pt plot, the header and the battery row.
            XCTAssertGreaterThan(image.size.height, 180)
            let png = try XCTUnwrap(image.pngData())
            let file = "\(name)-\(scheme == .dark ? "dark" : "light").png"
            let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
            attachment.name = file
            attachment.lifetime = .keepAlways
            add(attachment)
            if let dir = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"], !dir.isEmpty {
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file))
            }
        }
    }

    /// The charge graph on its own draws at normal text size (look at the renders; the numbers here only say it drew).
    func testChargeGraphAtNormalSize() throws {
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        let pts = stride(from: 0, through: 40 * 60, by: 30).map { (at: t0.addingTimeInterval(Double($0)), f: Double($0) / 2400) }
        let curve = ChargeCurve.Series(soc: pts.map { .init(at: $0.at, value: 41 + 18 * $0.f) }, power: pts.map { .init(at: $0.at, value: 11) },
                                       packAvgC: pts.map { .init(at: $0.at, value: 21 + 14 * $0.f) })
        let m = try XCTUnwrap(NowChargeGraphModel.make(series: curve, startPct: 41, nowPct: 59, target: 80, etaHours: 2, packC: 35, now: t0.addingTimeInterval(2400)))
        try render("charge-graph", NowChargeGraph(model: m).padding(16).frame(width: 393, alignment: .leading).themePage())
    }
}
