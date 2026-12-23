import SwiftUI
import XCTest
@testable import Rivolt

final class AppLinkTests: XCTestCase {
    private let server = URL(string: "https://rivolt.example")!
    private func of(_ s: String, server: String = "https://rivolt.example") -> AppLink { AppLink.of(URL(string: s)!, server: URL(string: server)!) }

    func testTheSitesPagesOpenInTheApp() {
        XCTAssertEqual(of("https://rivolt.example/terms"), .page(.terms))
        XCTAssertEqual(of("https://rivolt.example/privacy/"), .page(.privacy))
        XCTAssertEqual(of("https://Rivolt.example/support#free-and-pro"), .page(SitePageRef(name: "support", anchor: "free-and-pro")))
        XCTAssertEqual(of("https://rivolt.example/terms/2026-10-23"), .page(SitePageRef(name: "terms-2026-10-23")))
        XCTAssertEqual(of("https://rivolt.example/settings#plan"), .plan)
        XCTAssertEqual(of("http://10.0.0.2:8080/terms", server: "http://10.0.0.2:8080"), .page(.terms))
        XCTAssertEqual(AppLink.of(URL(string: "/terms", relativeTo: server)!, server: server), .page(.terms), "a relative link of a page")
    }

    func testOtherSitesOpenInTheBrowserSheetAndMailInTheMailSheet() {
        for s in ["https://openstreetmap.org/copyright", "https://rivolt.example.evil.test/terms", "https://rivolt.example:444/terms"] {
            XCTAssertEqual(of(s), .web(URL(string: s)!), s)
        }
        XCTAssertEqual(of("mailto:help@example.com"), .mail("help@example.com"))
        XCTAssertEqual(of("mailto:help@example.com?subject=x"), .mail("help@example.com"))
    }

    func testTheNoticesSettingsLinksOpenTheAppsOwnScreens() {
        XCTAssertEqual(of("https://rivolt.example/settings#export"), .settings(.export))
        XCTAssertEqual(of("https://rivolt.example/settings?tab=data#delete-history"), .settings(.deleteHistory))
        XCTAssertEqual(of("https://rivolt.example/settings?tab=account#rivian"), .settings(.rivian))
        XCTAssertEqual(of("https://rivolt.example/settings#security"), .settings(.passkeys))
        XCTAssertEqual(of("https://rivolt.example/settings#weekly-recap"), .settings(.recaps))
        XCTAssertEqual(of("https://rivolt.example/settings#r2-arrival"), .settings(.r2Month))
        XCTAssertEqual(of("https://rivolt.example/settings#receipts"), .settings(.receipts))
        XCTAssertEqual(of("https://rivolt.example/settings#ambient-temp"), .settings(.outsideTemperature))
        XCTAssertEqual(of("https://other.example/settings#export"), .web(URL(string: "https://other.example/settings#export")!))
    }

    func testWhatTheAppHasNoScreenForIsLeftToTheSystem() {
        for s in ["https://rivolt.example/settings", "https://rivolt.example/terms/latest", "https://rivolt.example/terms/2026-1-3", "mailto:", "tel:5550100", "app-settings:x"] {
            XCTAssertEqual(of(s), .system, s)
        }
    }

    func testAPagesAddressIsTheWebs() {
        XCTAssertEqual(SitePageRef(name: "support", anchor: "free-and-pro").url(on: server).absoluteString, "https://rivolt.example/support#free-and-pro")
        XCTAssertEqual(SitePageRef(name: "terms-2026-10-23").url(on: server).absoluteString, "https://rivolt.example/terms/2026-10-23")
    }
}

final class SiteMarkdownTests: XCTestCase {
    func testBlocks() {
        let md = "# Support\n\nOne\ntwo.\n\n## Free and Pro\n- a **b**\n- c\n  more\n\n1. first\n2. second\nAfter\n\n#not a heading"
        XCTAssertEqual(SiteMarkdown.blocks(md), [
            .heading(level: 1, text: "Support", id: nil), .paragraph("One two."), .heading(level: 2, text: "Free and Pro", id: "free-and-pro"),
            .item(marker: "•", text: "a **b**"), .item(marker: "•", text: "c more"), .item(marker: "1.", text: "first"), .item(marker: "2.", text: "second After"),
            .paragraph("#not a heading"),
        ])
        XCTAssertEqual(SiteMarkdown.blocks(""), [])
    }

    /// The same ids as the web's headingId.ts, so a link to a section lands on it.
    func testAnchorsAreTheWebs() {
        XCTAssertEqual(SiteMarkdown.anchor("2. Unofficial access to Rivian: the main risk"), "2")
        XCTAssertEqual(SiteMarkdown.anchor("Free and Pro"), "free-and-pro")
        XCTAssertEqual(SiteMarkdown.anchor("What we don’t do (yet)"), "what-we-dont-do-yet")
        XCTAssertEqual(SiteMarkdown.anchor("Café"), "cafe")
        XCTAssertNil(SiteMarkdown.anchor("—"))
    }

    func testInlineMarksAndLinks() {
        let s = SiteMarkdown.inline("See the [Terms](/terms#2), **now**.", server: URL(string: "https://rivolt.example")!)
        XCTAssertEqual(String(s.characters), "See the Terms, now.")
        XCTAssertEqual(s.runs.compactMap(\.link).map(\.absoluteURL.absoluteString), ["https://rivolt.example/terms#2"])
        let words = SiteMarkdown.inline("[Sign up](/signup) first.", server: URL(string: "https://rivolt.example")!)
        XCTAssertEqual(String(words.characters), "Sign up first.")
        XCTAssertTrue(words.runs.allSatisfy { $0.link == nil }, "the app has no such screen: words only")
    }

    /// The real pages: every block is drawn, nothing is left as raw Markdown, and every link opens in the app.
    func testTheRealPagesReadClean() throws {
        let content = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../web/src/content").standardized
        let server = URL(string: "https://rivolt.example")!
        let files = try FileManager.default.contentsOfDirectory(at: content, includingPropertiesForKeys: nil).filter { $0.pathExtension == "md" }
        XCTAssertGreaterThan(files.count, 8)
        for f in files {
            for b in SiteMarkdown.blocks(try String(contentsOf: f, encoding: .utf8)) {
                let text: String
                switch b { case .heading(_, let t, _): text = t; case .paragraph(let t): text = t; case .item(_, let t): text = t }
                let shown = SiteMarkdown.inline(text, server: server)
                let plain = String(shown.characters)
                XCTAssertFalse(plain.contains("**") || plain.contains("](") || plain.hasPrefix("|") || plain.hasPrefix(">"), "\(f.lastPathComponent): \(plain.prefix(80))")
                for link in shown.runs.compactMap(\.link) {
                    XCTAssertNotEqual(AppLink.of(link, server: server), .system, "\(f.lastPathComponent): \(link.absoluteString)")
                }
            }
        }
    }

    func testTheServersAnswerDecodes() throws {
        let p = try JSON.decoder().decode(SitePage.self, from: Data(#"{"name":"terms","markdown":"T","earlier":["2026-10-23"]}"#.utf8))
        XCTAssertEqual(p, SitePage(name: "terms", markdown: "T", earlier: ["2026-10-23"]))
        XCTAssertEqual(SitePageText.dateText("2026-10-23"), "October 23, 2026")
    }
}
