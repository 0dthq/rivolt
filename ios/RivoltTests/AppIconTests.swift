import SwiftUI
import XCTest
@testable import Rivolt

/// The UI icons come from one place: web/src/icons/set, through AppIcon. The simulator reads the Mac's file system, so the
/// sources are read from the checkout.
final class AppIconTests: XCTestCase {
    private var ios: URL { URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent() }
    private var set: URL { ios.deletingLastPathComponent().appendingPathComponent("web/src/icons/set") }

    func testEveryIconHasItsImages() {
        for icon in AppIcon.allCases {
            XCTAssertNotNil(UIImage(named: icon.assetName()), "\(icon.rawValue) has no image in Icons.xcassets")
            if icon.hasOn {
                XCTAssertNotNil(UIImage(named: icon.assetName(on: true)), "\(icon.rawValue)-on has no image in Icons.xcassets")
            }
        }
    }

    @MainActor
    func testAnImageScaleAroundAnIconDoesNotLoseIt() throws {
        for scale in [Image.Scale.small, .medium, .large] {
            let renderer = ImageRenderer(content: AppIconView(.add, size: 40, relativeTo: nil).foregroundStyle(.black).imageScale(scale))
            let image = try XCTUnwrap(renderer.cgImage)
            var alpha = [UInt8](repeating: 0, count: image.width * image.height)
            let context = try XCTUnwrap(CGContext(data: &alpha, width: image.width, height: image.height, bitsPerComponent: 8,
                                                  bytesPerRow: image.width, space: CGColorSpaceCreateDeviceGray(),
                                                  bitmapInfo: CGImageAlphaInfo.alphaOnly.rawValue))
            context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
            XCTAssertTrue(alpha.contains { $0 > 128 }, "nothing is drawn at image scale \(scale)")
        }
    }

    /// A sign typed into a label is an icon drawn twice over: an arrow that opens or closes a string, or any of the others.
    /// An arrow between two values ("52% → 80%") is text.
    func testNoSourceTypesASignForAnIcon() throws {
        let sign = try NSRegularExpression(pattern: #""[←→↑↓↗↙]|[^\s"] [←→↑↓↗↙]"|[◀▶‹›✓✕⚠⚡☾★☆▾▸]"#)
        // The map engine draws its labels as text: the wind's arrow stays a character there.
        let allowed = [#"parts.append("\(w.kind == .head"#]
        for folder in ["Rivolt", "RivoltWidgets"] {
            let files = try XCTUnwrap(FileManager.default.enumerator(at: ios.appendingPathComponent(folder), includingPropertiesForKeys: nil))
            for case let url as URL in files where url.pathExtension == "swift" {
                for line in try String(contentsOf: url, encoding: .utf8).split(separator: "\n") {
                    let code = line.trimmingCharacters(in: .whitespaces)
                    if code.hasPrefix("//") || allowed.contains(where: code.contains) { continue }
                    XCTAssertNil(sign.firstMatch(in: code, range: NSRange(code.startIndex..., in: code)), "\(url.lastPathComponent): \(code)")
                }
            }
        }
    }

    func testTheCasesAreTheSVGFiles() throws {
        let names = try FileManager.default.contentsOfDirectory(atPath: set.path)
            .filter { $0.hasSuffix(".svg") }.map { String($0.dropLast(4)) }
        XCTAssertEqual(Set(AppIcon.allCases.map(\.rawValue)), Set(names.filter { !$0.hasSuffix("-on") }))
        XCTAssertEqual(Set(AppIcon.allCases.filter(\.hasOn).map { $0.rawValue + "-on" }), Set(names.filter { $0.hasSuffix("-on") }))
    }

    func testNoSourceDrawsASystemSymbol() throws {
        // Files that may name an SF Symbol, each with why (something only Apple can draw). None today.
        let allowed: Set<String> = []
        var read = 0
        for folder in ["Rivolt", "RivoltWidgets", "RivoltNotificationService"] {
            let files = try XCTUnwrap(FileManager.default.enumerator(at: ios.appendingPathComponent(folder), includingPropertiesForKeys: nil))
            for case let url as URL in files where url.pathExtension == "swift" && !allowed.contains(url.lastPathComponent) {
                read += 1
                let text = try String(contentsOf: url, encoding: .utf8)
                for banned in ["systemName:", "systemImage:"] {
                    XCTAssertFalse(text.contains(banned), "\(url.lastPathComponent) uses \(banned) — draw an AppIcon instead")
                }
            }
        }
        XCTAssertGreaterThan(read, 100, "the sources were not found")
    }
}
