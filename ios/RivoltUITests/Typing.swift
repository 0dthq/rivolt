import XCTest

extension XCUIElement {
    /// Types into a field that still has the keyboard when the typing starts. On GitHub's Macs the keyboard of a tapped field
    /// went away again while the test waited for the app to be idle, and `typeText` then fails with "no keyboard focus".
    func tapAndType(_ text: String) {
        let focused = NSPredicate(format: "hasKeyboardFocus == true")
        for _ in 0..<3 {
            tap()
            if XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: focused, object: self)], timeout: 5) == .completed { break }
        }
        typeText(text)  // still no keyboard after three taps: this says so
    }
}
