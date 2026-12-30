import SwiftUI
import WidgetKit
import XCTest
@testable import Rivolt

/// Renders the widgets from the shared fixtures to PNGs (every family, fresh and
/// stale, light and dark) so the look can be reviewed from CI without a device.
/// Like the Now card renders: it asserts only that each view renders.
@MainActor
final class WidgetSnapshotTests: XCTestCase {
    private let families: [(name: String, family: WidgetFamily, size: CGSize)] = [
        ("small", .systemSmall, CGSize(width: 158, height: 158)),
        ("medium", .systemMedium, CGSize(width: 338, height: 158)),
        ("lock-circular", .accessoryCircular, CGSize(width: 76, height: 76)),
        ("lock-rectangular", .accessoryRectangular, CGSize(width: 172, height: 76)),
        ("lock-inline", .accessoryInline, CGSize(width: 257, height: 22)),
    ]

    func testRenderEveryFamily() throws {
        var snap = WidgetSnapshot.sample
        let read = Date(timeIntervalSince1970: 1_798_000_000)
        snap.fetched = read
        let cases: [(String, WidgetContent, Date)] = [
            ("fresh", .data(snap), read.addingTimeInterval(120)),
            ("stale", .data(snap), read.addingTimeInterval(48 * 3600)),
            ("signedout", .signedOut, read),
        ]
        for (label, content, date) in cases {
            for f in families {
                try render("widget-\(f.name)-\(label)", NowWidgetView(entry: NowEntry(date: date, content: content), family: f.family), size: f.size, lock: f.name.hasPrefix("lock"))
            }
        }
    }

    /// The narrowest Lock Screen card with a long month and a four-figure total: the first line stays on one line.
    func testRenderNarrowLockCardWithALongFirstLine() throws {
        var snap = WidgetSnapshot.sample
        snap.month = Date(timeIntervalSince1970: 1_789_473_600) // September 15, 2026
        snap.spend = 1234
        let read = Date(timeIntervalSince1970: 1_798_000_000)
        snap.fetched = read
        try render("widget-lock-rectangular-narrow", NowWidgetView(entry: NowEntry(date: read.addingTimeInterval(120), content: .data(snap)), family: .accessoryRectangular),
                   size: CGSize(width: 157, height: 72), lock: true)
    }

    private func render(_ name: String, _ widget: NowWidgetView, size: CGSize, lock: Bool) throws {
        for scheme in [ColorScheme.light, .dark] {
            let view = widget
                .padding(lock ? 0 : 16)
                .frame(width: size.width, height: size.height)
                // The widget's own background (the system draws it in a real widget), so the render shows the look.
                .background { if lock { Color.black.opacity(0.6) } else { NowWidgetBackground() } }
                .environment(\.colorScheme, lock ? .dark : scheme)
            let renderer = ImageRenderer(content: view)
            renderer.scale = 3
            let image = try XCTUnwrap(renderer.uiImage, "\(name) did not render")
            XCTAssertGreaterThan(image.size.width, 10)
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
            if lock { break }
        }
    }
}
