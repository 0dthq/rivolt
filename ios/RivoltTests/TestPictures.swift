import SwiftUI
import XCTest
@testable import Rivolt

/// ImageRenderer's picture is drawn only when pngData() asks for it, and CoreGraphics waits about 2 s for that. The first
/// blur a test process draws compiles its GPU filter (3.9 s on a runner), and whichever test drew it got nil. So a small
/// card with the app's shadows is drawn first, once per process, and waited for. Each test's picture is then taken once.
@MainActor
private enum FirstPicture {
    static var drawn = false

    static func wait() {
        guard !drawn else { return }
        drawn = true
        let limit = Date().addingTimeInterval(60)
        repeat {
            let card = ImageRenderer(content: Color.clear.frame(width: 40, height: 40).themeCard().padding(24))
            if card.uiImage?.pngData() != nil { return }
        } while Date() < limit
        XCTFail("no picture in 60 s: the simulator cannot draw a card with a blurred shadow")
    }
}

extension UIImage {
    /// Every test takes its PNG through here, not through pngData().
    @MainActor func testPNG() -> Data? {
        FirstPicture.wait()
        XCTAssertLessThan(cannotDrawShare, 0.05, "a view ImageRenderer cannot draw stands in the picture (a chart: .environment(\\.chartScrubs, false))")
        return pngData()
    }

    /// How much of the picture is the yellow of `ImageRenderer`'s "cannot draw this" sign.
    private var cannotDrawShare: Double {
        guard let cg = cgImage else { return 0 }
        var pixels = [UInt8](repeating: 0, count: cg.width * cg.height * 4)
        pixels.withUnsafeMutableBytes { raw in
            let context = CGContext(data: raw.baseAddress, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: cg.width * 4,
                                    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
            context?.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        }
        var yellow = 0
        for i in stride(from: 0, to: pixels.count, by: 4) where pixels[i] > 230 && pixels[i + 1] > 180 && pixels[i + 2] < 60 { yellow += 1 }
        return Double(yellow) / Double(cg.width * cg.height)
    }
}
