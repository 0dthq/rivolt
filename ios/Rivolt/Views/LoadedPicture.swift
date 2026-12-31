import SwiftUI

enum PicturePhase { case loading, loaded(Image), failed }

/// A picture loaded from an address, telling its content closure whether it is loading, loaded or failed. `AsyncImage` reports no failure for a
/// bad status or an unreadable body on every path, and the Now card and the Live second try both hang on a failure being seen.
/// The request is the same one `AsyncImage` makes (`URLSession.shared`, the same cache).
struct LoadedPicture<Content: View>: View {
    let url: URL
    let content: (PicturePhase) -> Content
    @State private var phase: PicturePhase = .loading

    init(url: URL, @ViewBuilder content: @escaping (PicturePhase) -> Content) {
        self.url = url
        self.content = content
    }

    var body: some View {
        content(phase)
            .task(id: url) {
                phase = .loading
                do {
                    let (data, response) = try await URLSession.shared.data(from: url)
                    if Task.isCancelled { return }
                    if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { phase = .failed; return }
                    if let ui = UIImage(data: data) { phase = .loaded(Image(uiImage: ui)) } else { phase = .failed }
                } catch {
                    // A load cancelled by a new address ends in URLError(.cancelled), not CancellationError: it is no failure.
                    if !Task.isCancelled { phase = .failed }
                }
            }
    }
}
