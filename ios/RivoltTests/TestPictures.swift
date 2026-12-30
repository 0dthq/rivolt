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
        return pngData()
    }
}
