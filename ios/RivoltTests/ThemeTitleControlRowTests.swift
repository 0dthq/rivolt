import SwiftUI
import XCTest
@testable import Rivolt

/// A period's new label can move its control to the other line of a header. The control must stay the same one, or the sheet it opened closes.
@MainActor
final class ThemeTitleControlRowTests: XCTestCase {
    private final class Box: ObservableObject {
        @Published var label = "Oct 2026"
        var made = Set<UUID>()
        var height: CGFloat = 0
    }

    /// Holds its own sheet, as `PeriodControl` does.
    private struct Control: View {
        @ObservedObject var box: Box
        @State private var open = false
        @State private var id = UUID()
        var body: some View {
            Text(box.label).fixedSize()
                .onAppear { box.made.insert(id); open = true }
                .sheet(isPresented: $open) { Text("Time scope") }
        }
    }

    private struct Page<Row: View>: View {
        @ObservedObject var box: Box
        let row: Row
        var body: some View {
            row.background(GeometryReader { g in Color.clear.onAppear { box.height = g.size.height }.onChange(of: g.size.height) { _, h in box.height = h } })
                .frame(width: 330)
        }
    }

    private func wait(_ what: String, _ done: () -> Bool) {
        let end = Date().addingTimeInterval(10)
        while !done(), Date() < end { RunLoop.current.run(until: Date().addingTimeInterval(0.05)) }
        XCTAssertTrue(done(), what)
    }

    private func check(_ box: Box, _ row: some View) throws {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIHostingController(rootView: Page(box: box, row: row))
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { host.dismiss(animated: false); window.isHidden = true }
        wait("the sheet opens") { host.presentedViewController != nil && box.height > 0 }
        let sheet = host.presentedViewController, one = box.height
        for (label, twoLines) in [("Jan 1, 2024 – Jan 29, 2026, both days", true), ("Oct 2026", false)] {
            box.label = label
            wait("the row changes its lines for \(label)") { twoLines ? box.height > one + 10 : box.height == one }
            RunLoop.current.run(until: Date().addingTimeInterval(1)) // a sheet that closes is gone by now
            XCTAssertTrue(host.presentedViewController === sheet && sheet?.isBeingDismissed == false, "the sheet stays open for \(label)")
        }
        XCTAssertEqual(box.made.count, 1, "one control all along")
    }

    func testASheetStaysOpenWhenItsLabelMovesTheControlToTheOtherLine() throws {
        let box = Box()
        try check(box, ThemeTitleControlRow { Text("Sleep and idle-awake").fixedSize(); Control(box: box) })
    }

    func testTheSameInACardsHeader() throws {
        let box = Box()
        try check(box, ThemeSection(title: "Sleep and idle-awake", control: AnyView(Control(box: box))) { Text("Figures") })
    }
}
