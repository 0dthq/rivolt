import SwiftUI

/// The parts of a shared trip image a person can add (the web's lib/shareParts.ts). All off is "Private", all on "Full details".
struct ShareParts: Codable, Equatable {
    var name = false
    var places = false
    var map = false
    var exact = false
    var cost = false

    static let priv = ShareParts()
    static let full = ShareParts(name: true, places: true, map: true, exact: true, cost: true)

    static let all: [(part: WritableKeyPath<ShareParts, Bool>, key: String, label: String)] = [
        (\.name, "name", "Trip name"),
        (\.places, "places", "Places: towns and chargers"),
        (\.map, "map", "Route map"),
        (\.exact, "exact", "Exact distances and times"),
        (\.cost, "cost", "Charging cost"),
    ]

    /// Private means nothing is on, a part this trip has no switch for included: it would show on the next trip that has one.
    var isPrivate: Bool { self == .priv }

    /// Every part this trip has something for is on.
    func isFull(has: ShareParts) -> Bool { Self.all.allSatisfy { !has[keyPath: $0.part] || self[keyPath: $0.part] } }

    /// One switch turned. A name or cost left on from another trip is dropped with it when this trip has none: its switch isn't there to see.
    func turning(_ part: WritableKeyPath<ShareParts, Bool>, _ on: Bool, has: ShareParts) -> ShareParts {
        var p = self
        p.name = name && has.name
        p.cost = cost && has.cost
        p[keyPath: part] = on
        return p
    }

    /// What the image leaves out. A name the person typed can hold a place, so with the name on it doesn't claim that none is named.
    var saysNot: String {
        let none = !places && !name
        if none { return map ? " No places are named." : " No places and no map." }
        return map ? "" : " No map."
    }

    /// "a, b and c".
    static func sentence(_ parts: [String?]) -> String {
        let has = parts.compactMap { $0 }
        guard let last = has.last, has.count > 1 else { return has.first ?? "" }
        return "\(has.dropLast().joined(separator: ", ")) and \(last)"
    }

    /// Why a part that is on is not on the image; nil when nothing is missing ("map", "places", "places and map").
    static func missingSays(_ missing: String, failed: Bool) -> String? {
        guard !missing.isEmpty else { return nil }
        let them = missing == "map" ? "it" : "them"
        return failed ? "The \(missing) couldn't be loaded, so the image leaves \(them) out."
            : "This trip has no \(missing) that can be shared, so the image leaves \(them) out."
    }
}

/// The last choice, on this phone and for this account only: another account on it starts at Private, and so does an unreadable note.
enum ShareMemory {
    /// The two images with these choices; each keeps its own.
    enum Card: String { case trip = "tripCard", receipt = "tripReceipt" }

    private static func key(_ card: Card, _ userID: String) -> String { "rivolt.\(card.rawValue).\(userID)" }

    static func parts(_ card: Card, userID: String?, defaults: UserDefaults = .standard) -> ShareParts {
        guard let userID, !userID.isEmpty, let data = defaults.data(forKey: key(card, userID)) else { return .priv }
        return (try? JSONDecoder().decode(ShareParts.self, from: data)) ?? .priv
    }

    static func keep(_ parts: ShareParts, _ card: Card, userID: String?, defaults: UserDefaults = .standard) {
        guard let userID, !userID.isEmpty, let data = try? JSONEncoder().encode(parts) else { return }
        defaults.set(data, forKey: key(card, userID))
    }
}

/// What a shared trip image shows: Private, Full details, or any mix of the parts this trip has something for (`has`).
struct ShareChoices: View {
    let parts: ShareParts
    let has: ShareParts
    /// Why a part that is on is not on the image.
    var missing: String?
    let choose: (ShareParts) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                preset("Private", .priv, on: parts.isPrivate)
                preset("Full details", .full, on: parts.isFull(has: has))
            }
            ForEach(ShareParts.all.filter { has[keyPath: $0.part] }, id: \.key) { p in
                Toggle(isOn: Binding(get: { parts[keyPath: p.part] }, set: { choose(parts.turning(p.part, $0, has: has)) })) {
                    Text(p.label).themeText(.value, color: Theme.textPrimary)
                }
                .tint(Theme.accentButton)
                .frame(minHeight: 40)
                // The system switch draws a little past its own frame: keep its edge in line with the boxes and Share.
                .padding(.trailing, 2)
                .accessibilityIdentifier("share-part-\(p.key)")
            }
            if let missing {
                Text(missing).themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-missing")
            }
        }
    }

    private func preset(_ label: String, _ p: ShareParts, on: Bool) -> some View {
        Button { choose(p) } label: {
            Text(label).font(Theme.sans(ThemeTokens.typeValue, on ? .semibold : .regular, relativeTo: .body))
                .foregroundStyle(on ? Theme.textPrimary : Theme.textBody)
                .frame(maxWidth: .infinity, minHeight: 44)
                .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(on ? Theme.accent : Theme.borderStrong, lineWidth: on ? 2 : 1))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The share sheet of a receipt image: the choices and what the image shows, the preview, and Share. The image is made on the phone; it makes no
/// link and uploads nothing. Nothing can be shared until the preview is the image: while a part is still coming, or the map is being drawn, Share waits.
struct ReceiptShareSheet<Choices: View>: View {
    /// What the card says; nil while it can't be made yet.
    let model: TripReceiptModel?
    /// What the image shows, in plain words.
    let says: String
    let fileName: String
    let previewTitle: String
    /// Why there is no image. `refused`: for good, so no choices are offered.
    var error: String?
    var refused = false
    /// The model still lacks something the person turned on.
    var waiting = false
    @ViewBuilder let choices: () -> Choices
    @Environment(\.dismiss) private var dismiss
    @Environment(AppState.self) private var state

    /// The picture on screen and the model it was made from; `done` once its map is in (or could not be drawn).
    private struct Painted { var model: TripReceiptModel; var png: Data; var done: Bool }
    @State private var painted: Painted?
    @State private var unpaintable = false
    /// The last map drawn, kept while other parts change.
    @State private var map: (segments: [String], picture: ShareBasemap.Picture?)?

    /// The preview is the image of the choices as they are now.
    private var ready: Bool { !waiting && error == nil && model != nil && painted?.model == model && painted?.done == true }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if !refused {
                        choices()
                        if error == nil, !unpaintable, !ready { Text("Adding to the image…").themeText(.subline).accessibilityIdentifier("share-waiting") }
                        if let segments = model?.map, let map, map.segments == segments, map.picture == nil {
                            Text("The map couldn't be drawn, so the image shows the route as a line.").themeText(.subline, color: Theme.estimate).fixedSize(horizontal: false, vertical: true)
                        }
                        if error == nil {
                            Text("\(says) Made on your device. Nothing is uploaded or posted, and no link is made.")
                                .themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-says")
                        }
                    }
                    if let words = error ?? (unpaintable ? "Couldn't make the receipt. Try again." : nil) {
                        Text(words).themeText(.value, color: Theme.estimate).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-error")
                    } else {
                        preview
                    }
                }
                .padding(4 * Theme.unit)
            }
            .background(ThemePageBackground().ignoresSafeArea())
            .safeAreaInset(edge: .bottom, spacing: 0) { if !refused { share } }
            .navigationTitle("Share this trip")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(refused ? "Close" : "Cancel") { dismiss() }.accessibilityIdentifier("trip-receipt-close") } }
            .task(id: model) { await paint() }
        }
    }

    private var preview: some View {
        Group {
            if let png = painted?.png, let image = UIImage(data: png) {
                Image(uiImage: image).resizable().aspectRatio(contentMode: .fit)
            } else {
                Theme.shareCardBackground.aspectRatio(1080.0 / 1500.0, contentMode: .fit)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusInner, style: .continuous).strokeBorder(Theme.border, lineWidth: 1))
        .accessibilityElement()
        .accessibilityLabel(painted.map { "Preview of the trip receipt. " + $0.model.text.replacingOccurrences(of: "\n", with: ". ") } ?? "Preview of the trip receipt")
        .accessibilityIdentifier("trip-receipt-preview")
    }

    /// Always in reach under the scrolling card, which is taller than the screen.
    private var share: some View {
        Group {
            if ready, let png = painted?.png {
                ShareLink(item: MoneySharePNG(data: png, name: fileName), message: Text(verbatim: SharedCard.appLink), preview: SharePreview(previewTitle, image: Image(uiImage: UIImage(data: png) ?? UIImage()))) {
                    Text("Share").frame(maxWidth: .infinity)
                }
            } else {
                Button {} label: { Text("Share").frame(maxWidth: .infinity) }.disabled(true)
            }
        }
        .buttonStyle(ThemeButtonStyle())
        .accessibilityIdentifier("share-image")
        .padding(4 * Theme.unit)
        .background(Theme.background)
        .overlay(alignment: .top) { Rectangle().fill(Theme.border).frame(height: 1) }
    }

    private func paint() async {
        guard let model else { return }
        let segments = model.map
        let known = segments == nil || map?.segments == segments
        guard let first = TripReceiptCanvas.png(model, basemap: known && segments != nil ? map?.picture : nil) else {
            unpaintable = true
            return
        }
        unpaintable = false
        painted = Painted(model: model, png: first, done: known)
        guard !known, let segments else { return }
        let picture = await ShareBasemap.render(segments: segments, width: Double(TripReceiptCanvas.mapSize.width), height: Double(TripReceiptCanvas.mapSize.height),
                                                server: state.mapServer, token: state.mapToken, light: true)
        if Task.isCancelled { return }
        let final = picture == nil ? nil : TripReceiptCanvas.png(model, basemap: picture)
        // No map, or no image with it: the route stays a line, and the sheet says so.
        map = (segments, final == nil ? nil : picture)
        painted = Painted(model: model, png: final ?? first, done: true)
    }
}

/// Sent beside a shared picture where the receiving app takes text too (Messages, Mail): the App Store link, marked so that App Store
/// Connect counts downloads from shares. Nothing about the person is in it.
enum SharedCard {
    static let appLink = "https://apps.apple.com/app/apple-store/id6825161352?pt=129653414&ct=share&mt=8"
}
