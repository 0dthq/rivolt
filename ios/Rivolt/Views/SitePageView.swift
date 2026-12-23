import SwiftUI

/// One of the site's public pages, drawn by the app from the server's own text. Links between the pages stay in this sheet.
struct SitePageView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    let ref: SitePageRef
    let server: URL
    let fetch: (String) async throws -> SitePage
    @State private var path: [SitePageRef] = []

    var body: some View {
        NavigationStack(path: $path) {
            page(ref).navigationDestination(for: SitePageRef.self) { page($0) }
        }
        .environment(\.openURL, OpenURLAction { url in
            if case .page(let next) = AppLink.of(url, server: server) { path.append(next) } else { openURL(url) }
            return .handled
        })
    }

    private func page(_ ref: SitePageRef) -> some View {
        SitePageBody(ref: ref, server: server, fetch: fetch)
            .navigationTitle(ref.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.font(Theme.sans(ThemeTokens.typeValue, .medium)).tint(Theme.accent)
                }
            }
    }
}

private struct SitePageBody: View {
    enum Phase: Equatable { case loading, loaded(SitePage), failed(old: Bool) }

    let ref: SitePageRef
    let server: URL
    let fetch: (String) async throws -> SitePage
    @State private var phase = Phase.loading
    @State private var attempt = 0
    @State private var web = false

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Group {
                    switch phase {
                    case .loading: ProgressView().controlSize(.large).frame(maxWidth: .infinity).padding(.top, 80)
                    case .loaded(let page): SitePageText(ref: ref, page: page, server: server)
                    case .failed(let old): failure(old: old)
                    }
                }
                .padding(4 * Theme.unit)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .onChange(of: phase) {
                guard case .loaded = phase, let anchor = ref.anchor else { return }
                Task { proxy.scrollTo(anchor, anchor: .top) } // once the text is laid out
            }
        }
        .themePage()
        .task(id: attempt) { await load() }
        .sheet(isPresented: $web) { SafariSheet(url: ref.url(on: server)).ignoresSafeArea() }
    }

    private func load() async {
        if case .loaded = phase { return }
        phase = .loading
        do {
            phase = .loaded(try await fetch(ref.name))
        } catch {
            guard !Task.isCancelled else { return }
            if case APIError.server(status: 404, _, _) = error { phase = .failed(old: true) } else { phase = .failed(old: false) }
        }
    }

    /// `old`: a self-hosted server from before the app could ask for the text. Its web page is there, and opens over the app.
    private func failure(old: Bool) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(old ? "This server can't send the page to the app." : "Couldn't load this page.").themeText(.value).fixedSize(horizontal: false, vertical: true)
            if !old { Button("Try again") { attempt += 1 }.buttonStyle(ThemeButtonStyle()) }
            Button("Show the web page here") { web = true }.buttonStyle(ThemeSecondaryButtonStyle())
        }
    }
}

struct SitePageText: View {
    let ref: SitePageRef
    let page: SitePage
    let server: URL

    static func dateText(_ day: String) -> String {
        guard let d = try? Date(day, strategy: .iso8601.year().month().day()) else { return day }
        return d.formatted(Date.FormatStyle(date: .long, time: .omitted, locale: Locale(identifier: "en_US"), timeZone: .gmt))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3 * Theme.unit) {
            if let day = ref.archivedOn {
                Text("This is the version of the Terms dated \(Self.dateText(day)). It does not change.")
                    .themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                link("Read the current Terms", to: .terms)
            }
            ForEach(Array(SiteMarkdown.blocks(page.markdown).enumerated()), id: \.offset) { _, block in
                switch block {
                case .heading(let level, let text, let id):
                    Text(SiteMarkdown.inline(text, server: server))
                        .font(Theme.sans(level == 1 ? 24 : 18, .semibold, relativeTo: level == 1 ? .title : .title3))
                        .foregroundStyle(Theme.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.top, level == 1 ? 0 : 3 * Theme.unit)
                        .accessibilityAddTraits(.isHeader)
                        .id(id ?? "title")
                case .paragraph(let text): words(text)
                case .item(let marker, let text):
                    HStack(alignment: .firstTextBaseline, spacing: 2 * Theme.unit) {
                        Text(marker).themeText(.value, color: Theme.textTertiary).accessibilityHidden(marker == "•")
                        words(text)
                    }
                }
            }
            if let earlier = page.earlier, !earlier.isEmpty {
                Text("Earlier versions").themeText(.value, color: Theme.textPrimary).fontWeight(.semibold).padding(.top, 3 * Theme.unit).accessibilityAddTraits(.isHeader)
                ForEach(earlier, id: \.self) { day in link(Self.dateText(day), to: SitePageRef(name: "terms-" + day)) }
            }
        }
        .tint(Theme.accent)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func words(_ text: String) -> some View {
        Text(SiteMarkdown.inline(text, server: server)).themeText(.value, color: Theme.textBody).fixedSize(horizontal: false, vertical: true)
    }

    private func link(_ title: String, to ref: SitePageRef) -> some View {
        Link(title, destination: ref.url(on: server)).font(Theme.sans(ThemeTokens.typeValue, .medium))
    }
}
