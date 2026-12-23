import Foundation

/// `GET /api/app/pages/{name}`: the text of one of the site's public pages (Terms, Privacy, Support, the guides), the same file the web page shows.
struct SitePage: Decodable, Equatable {
    let name: String
    let markdown: String
    /// On "terms" only: the dates of the archived versions, newest first. Each is the page "terms-<date>".
    var earlier: [String]? = nil
}

/// A page to read in the app, and the section to open it at ("free-and-pro").
struct SitePageRef: Hashable, Identifiable {
    let name: String
    var anchor: String? = nil
    var id: String { name + "#" + (anchor ?? "") }

    static let terms = SitePageRef(name: "terms")
    static let privacy = SitePageRef(name: "privacy")
    static let support = SitePageRef(name: "support")

    /// The date of an archived Terms version, or nil for any other page.
    var archivedOn: String? { name.hasPrefix("terms-") ? String(name.dropFirst("terms-".count)) : nil }

    var title: String {
        switch name {
        case "terms": return "Terms"
        case "privacy": return "Privacy policy"
        case "support": return "Support"
        case "credits": return "Credits"
        default: return archivedOn == nil ? "Guide" : "Earlier Terms"
        }
    }

    /// The page's address on a server.
    func url(on server: URL) -> URL {
        let path = archivedOn.map { "terms/" + $0 } ?? name
        guard let anchor, var c = URLComponents(url: server.appending(path: path), resolvingAgainstBaseURL: false) else { return server.appending(path: path) }
        c.fragment = anchor
        return c.url ?? server.appending(path: path)
    }
}

/// Where a link opens. Everything a person can only read opens inside the app: the site's own pages are drawn by the app, other websites open
/// in a browser sheet over it.
enum AppLink: Equatable {
    case page(SitePageRef)
    /// The plan and its subscription (the server's notices link to it).
    case plan
    /// A row of Settings (the server's notices link to the export).
    case settings(SettingsLogic.Row)
    case mail(String)
    case web(URL)
    /// Not for the app to open: the system decides.
    case system

    private static let pages: Set<String> = ["terms", "privacy", "support", "safe-to-connect", "driver-account", "r2", "credits", "moving-from-electrafi"]

    /// The web's anchors of the settings the app has too.
    private static let settings: [String: SettingsLogic.Row] = ["export": .export, "delete-history": .deleteHistory, "rivian": .rivian,
                                                                "passkeys": .passkeys, "security": .passkeys, "weekly-recap": .recaps, "trip-recap": .recaps,
                                                                "onboarding-email": .recaps, "r2-arrival": .r2Month, "ambient-temp": .outsideTemperature, "receipts": .receipts]

    static func of(_ link: URL, server: URL) -> AppLink {
        let url = link.absoluteURL
        switch url.scheme?.lowercased() {
        case "mailto":
            let address = URLComponents(url: url, resolvingAgainstBaseURL: false)?.path ?? ""
            return address.contains("@") ? .mail(address) : .system
        case "https", "http": break
        default: return .system
        }
        guard url.host()?.lowercased() == server.host()?.lowercased(), url.port == server.port else { return .web(url) }
        let parts = url.pathComponents.filter { $0 != "/" }
        let anchor = url.fragment.flatMap { $0.isEmpty ? nil : $0 }
        if parts.count == 1, pages.contains(parts[0]) { return .page(SitePageRef(name: parts[0], anchor: anchor)) }
        if parts.count == 2, parts[0] == "terms", isDate(parts[1]) { return .page(SitePageRef(name: "terms-" + parts[1], anchor: anchor)) }
        if parts == ["settings"], let anchor {
            if anchor == "plan" { return .plan }
            if let row = settings[anchor] { return .settings(row) }
        }
        return .system
    }

    private static func isDate(_ s: String) -> Bool {
        let p = s.split(separator: "-", omittingEmptySubsequences: false)
        return p.map(\.count) == [4, 2, 2] && p.allSatisfy { $0.allSatisfy { $0.isASCII && $0.isNumber } }
    }
}

/// The Markdown the site's pages are written in, as blocks to draw: headings, paragraphs, flat lists (the web's `miniMarkdown`, less what the pages
/// don't use). The inline marks stay in the text for `AttributedString`.
enum SiteMarkdown {
    enum Block: Equatable {
        /// `id` is the web's anchor for the section, nil for the page's title.
        case heading(level: Int, text: String, id: String?)
        case paragraph(String)
        /// `marker` is "•" or the item's number.
        case item(marker: String, text: String)
    }

    static func blocks(_ markdown: String) -> [Block] {
        var out: [Block] = []
        var open = false // the last block still takes the next line
        for raw in markdown.replacingOccurrences(of: "\r\n", with: "\n").split(separator: "\n", omittingEmptySubsequences: false) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.isEmpty { open = false; continue }
            let hashes = line.prefix { $0 == "#" }.count
            if (1...6).contains(hashes), line.dropFirst(hashes).first == " " {
                let text = line.dropFirst(hashes).trimmingCharacters(in: .whitespaces)
                out.append(.heading(level: hashes, text: text, id: hashes == 1 ? nil : anchor(text)))
                open = false
            } else if let (marker, text) = item(line) {
                out.append(.item(marker: marker, text: text))
                open = true
            } else if open, case .paragraph(let before)? = out.last {
                out[out.count - 1] = .paragraph(before + " " + line)
            } else if open, case .item(let marker, let before)? = out.last {
                out[out.count - 1] = .item(marker: marker, text: before + " " + line)
            } else {
                out.append(.paragraph(line))
                open = true
            }
        }
        return out
    }

    private static func item(_ line: String) -> (String, String)? {
        for m in ["- ", "* ", "+ "] where line.hasPrefix(m) { return ("•", line.dropFirst(2).trimmingCharacters(in: .whitespaces)) }
        let digits = line.prefix { $0.isASCII && $0.isNumber }
        guard !digits.isEmpty, digits.count <= 3, line.dropFirst(digits.count).hasPrefix(". ") else { return nil }
        return (digits + ".", line.dropFirst(digits.count + 2).trimmingCharacters(in: .whitespaces))
    }

    /// The web's id for a "##" heading (`headingId.ts`): the number of a numbered one, else a slug of its words.
    static func anchor(_ text: String) -> String? {
        let digits = text.prefix { $0.isASCII && $0.isNumber }
        if !digits.isEmpty, text.dropFirst(digits.count).first == "." { return String(digits) }
        let plain = text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX")).lowercased()
            .filter { !"'‘’".contains($0) }
        let words = plain.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
        return words.isEmpty ? nil : words.joined(separator: "-")
    }

    /// A block's text with its marks applied; a link to a path of the site is resolved on `server`. A link the app has no screen for (the guides' /signup)
    /// is only its words: nothing here leads out of the app.
    static func inline(_ text: String, server: URL) -> AttributedString {
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        guard var out = try? AttributedString(markdown: text, options: options, baseURL: server) else { return AttributedString(text) }
        for run in out.runs { if let link = run.link, AppLink.of(link, server: server) == .system { out[run.range].link = nil } }
        return out
    }
}
