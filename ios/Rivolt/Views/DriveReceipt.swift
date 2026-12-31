import SwiftUI

/// Where one drive's share sheet gets the route and the area names: only the server's cut postcard (the start, the end and the saved home are
/// already off the line). The app trims nothing and names nothing itself.
protocol DriveShareSource {
    func drivePostcard(id: String, places: Bool) async throws -> DrivePostcard
    func drivePostcardLegs(ids: [String]) async throws -> DrivePostcard
}

extension APIClient: DriveShareSource {}

/// What the server gave for one drive's image.
struct DriveShare: Equatable {
    struct Places: Equatable {
        let start: String
        let end: String
    }

    var id: String
    var segments: [String]?
    /// On a merged round trip, which leg each segment is from.
    var of: [Int]?
    var places: Places?
    /// Names were asked for.
    var asked = false
    var failed = false
    /// Why there is no map at all, said where its switch would be.
    var noMap: String?
}

struct DriveReceipt {
    let model: TripReceiptModel
    /// What the image shows, in plain words.
    let says: String
}

/// The receipt of one finished drive, the web's `buildDriveReceiptModel`, `driveReceiptSays` and `legWays` (lib/driveReceipt.ts).
enum DriveReceiptLogic {
    static let footer = ["Recorded with Rivolt · rivolt.dev/app", "Not affiliated with Rivian."]

    /// The kind and the day, never a place or the time.
    static func fileName(_ start: Date, calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: start)
        return String(format: "rivolt-drive-%04d-%02d-%02d.png", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// Which way each leg of a merged round trip goes: there up to the leg that ends farthest from the start, back after it. The start is where
    /// the chain closes, the last leg's end. Empty when it can't be told: nothing recorded, or back there partway through.
    static func legWays(start: (Double, Double), ends: [(Double, Double)]) -> [String] {
        func set(_ p: (Double, Double)) -> Bool { p.0 != 0 || p.1 != 0 }
        let origin = ends.last.flatMap { set($0) ? $0 : nil } ?? start
        guard set(origin), !ends.isEmpty else { return [] }
        let k = cos(origin.0 * .pi / 180)
        let far = ends.map { set($0) ? hypot($0.0 - origin.0, ($0.1 - origin.1) * k) : 0 }
        if ends.dropLast().enumerated().contains(where: { set($0.element) && far[$0.offset] < 0.005 }) { return [] } // about 500 m
        let turn = far.firstIndex(of: far.max() ?? 0) ?? 0
        return ends.indices.map { $0 <= turn ? "out" : "back" }
    }

    private static func oneLeg(_ d: ActivityDrive) -> Bool { (d.roundTripLegs ?? 1) <= 1 }

    /// The switches this drive has something to show for. A drive has none for a name or exact figures.
    static func has(_ d: ActivityDrive, share: DriveShare?) -> ShareParts {
        let map = share?.segments != nil
        return ShareParts(name: false, places: map && oneLeg(d), map: map, exact: false, cost: (d.estimatedCost ?? 0) > 0)
    }

    /// Full details is the button, never the switches alone: only it adds the time of day.
    static func isFull(_ parts: ShareParts, has: ShareParts) -> Bool {
        var all = has
        all.exact = true
        return parts.isFull(has: all)
    }

    /// The server's answer for this drive. A request that fails keeps the route already in hand. A merged round trip is never asked for names:
    /// its id is the first leg's, so they would be that leg's ends.
    static func load(_ source: some DriveShareSource, drive d: ActivityDrive, places: Bool, previous: DriveShare?) async -> DriveShare {
        let prior = previous?.id == d.id ? previous : nil
        var share = DriveShare(id: d.id, asked: places)
        do {
            let p: DrivePostcard
            if oneLeg(d) {
                p = try await source.drivePostcard(id: d.id, places: places)
                if places, let start = p.start?.label, let end = p.end?.label { share.places = .init(start: start, end: end) }
            } else {
                guard let legs = d.legs, legs.count > 1 else { return share }
                p = try await source.drivePostcardLegs(ids: legs.map(\.id))
                share.of = p.of
            }
            share.segments = p.route.segments.isEmpty ? nil : p.route.segments
        } catch {
            share.segments = prior?.segments
            share.of = prior?.of
            share.failed = true
            switch error {
            case APIError.server(409, _, _): share.noMap = "This drive has no route to draw."
            case APIError.server(422, _, _): share.noMap = "This drive is too short for a map. The start and end are hidden, and too little is left."
            default: break
            }
        }
        return share
    }

    /// Why a part that is on is not on the image; nil while it is still coming, and when the no-map reason already says it.
    static func missingSays(_ parts: ShareParts, share: DriveShare?, places: Bool) -> String? {
        guard let share, share.noMap == nil, !places || share.asked else { return nil }
        let missing = [places && share.places == nil ? "places" : nil, parts.map && share.segments == nil ? "map" : nil].compactMap { $0 }
        return ShareParts.missingSays(missing.joined(separator: " and "), failed: share.failed, what: "drive")
    }

    static func receipt(_ d: ActivityDrive, vehicle: String, metric: Bool, parts: ShareParts, share: DriveShare?, ways: [String], full: Bool,
                        sample: Bool, calendar: Calendar) -> DriveReceipt {
        let k = metric ? 1.609344 : 1
        let unit = metric ? "km" : "mi"
        let locale = calendar.locale ?? .current
        let distance = "\(Int((d.distanceMi * k).rounded()).formatted(.number.locale(locale))) \(unit)"
        let seconds = max(0, ActivityLogic.duration(d) ?? 0)
        var f = Date.FormatStyle(locale: locale, timeZone: calendar.timeZone).weekday(.wide).day().month(.wide)
        f.calendar = calendar
        let day = d.startedAt.formatted(f)
        let times = full ? "\(clock(d.startedAt, "jmm", calendar)) – \(clock(d.endedAt, "jmmz", calendar))" : ""
        // Both ends or neither: one name alone would read as the whole drive. The same area twice is said once.
        let p = parts.places ? share?.places.flatMap { $0.start.isEmpty || $0.end.isEmpty ? nil : $0 } : nil
        let way = p.map { $0.start == $0.end ? $0.start : "\($0.start) → \($0.end)" } ?? ""
        let legs = d.roundTripLegs ?? 1
        var totals: [TripReceiptModel.Total] = []
        if d.energyUsedKwh > 0 && d.distanceMi > 0 { totals.append(.init(label: "Efficiency", value: "\(MoneyLogic.fixed(d.distanceMi * k / d.energyUsedKwh, 2)) \(unit)/kWh")) }
        if d.startSocPct > 0 && d.endSocPct > 0 { totals.append(.init(label: "Battery", value: "\(Int(d.startSocPct.rounded()))% → \(Int(d.endSocPct.rounded()))%")) }
        var cost: TripReceiptModel.Total?
        if parts.cost, let c = d.estimatedCost, c > 0 { cost = .init(label: "Charging cost (estimate)", value: MoneyLogic.money(c, d.estimatedCurrency ?? "USD")) }
        let segments = parts.map ? share?.segments : nil
        // Each segment's way, when both ways are among them.
        let tags = segments == nil ? [] : (share?.of ?? []).map { $0 < ways.count ? ways[$0] : "" }
        let model = TripReceiptModel(
            head: (legs > 1 ? "RIVOLT · ROUND TRIP" : "RIVOLT · DRIVE", vehicle),
            title: way.isEmpty ? day : way,
            sub: [way.isEmpty ? "" : day, times, legs > 1 ? "\(legs) legs" : "", sample ? "Sample data" : ""].filter { !$0.isEmpty }.joined(separator: " · "),
            map: segments,
            ways: tags.contains("out") && tags.contains("back") ? .init(tags: tags, out: "There", back: "Back") : nil,
            lines: [],
            totals: totals,
            cost: cost,
            big: (distance, seconds >= 60 ? TripReceiptLogic.hmin((seconds / 60).rounded(.down) * 60) : ""),
            footer: footer,
            mapNames: !way.isEmpty)
        let has = ["the day", times.isEmpty ? nil : "start and end time", "distance", "driving time", way.isEmpty ? nil : "start and destination areas",
                   totals.contains { $0.label == "Efficiency" } ? "efficiency" : nil, totals.contains { $0.label == "Battery" } ? "charge levels" : nil,
                   cost == nil ? nil : "estimated charging cost"]
        let map = segments == nil ? " No map." : " The map leaves out the area around home, the start and the destination."
        return DriveReceipt(model: model, says: "Shows \(ShareParts.sentence(has)).\(way.isEmpty ? " No places are named." : "")\(map)")
    }

    private static func clock(_ date: Date, _ template: String, _ calendar: Calendar) -> String {
        let f = DateFormatter()
        f.locale = calendar.locale ?? .current
        f.timeZone = calendar.timeZone
        f.setLocalizedDateFormatFromTemplate(template)
        return f.string(from: date)
    }
}

/// "Share this drive" (the web's components/DriveReceiptSheet.tsx): one drive as a receipt. Private shows the day, distance, time, efficiency and
/// charge levels; places, the map and the cost are switches. The last choice is kept on this phone for the account.
struct DriveReceiptSheet: View {
    let drive: ActivityDrive
    /// On a merged round trip, the start and each leg's end as the detail screen read them, for There and Back; never on the image.
    var legEnds: (start: (Double, Double), ends: [(Double, Double)])?
    var calendar: Calendar = .current
    let userID: String?
    @Environment(AppState.self) private var state

    @State private var parts: ShareParts
    @State private var share: DriveShare?
    @State private var vehicle = ""

    init(drive: ActivityDrive, legEnds: (start: (Double, Double), ends: [(Double, Double)])? = nil, calendar: Calendar = .current, userID: String?) {
        self.drive = drive
        self.legEnds = legEnds
        self.calendar = calendar
        self.userID = userID
        _parts = State(initialValue: ShareMemory.parts(.driveReceipt, userID: userID))
    }

    /// Names are asked for only with Places on.
    private var askPlaces: Bool { parts.places && (drive.roundTripLegs ?? 1) <= 1 }

    private struct Ask: Hashable {
        var id: String
        var places: Bool
    }

    var body: some View {
        let sample = state.isDemo
        let mine = share?.id == drive.id ? share : nil
        let has = DriveReceiptLogic.has(drive, share: mine)
        let answered = sample || (mine.map { !askPlaces || $0.asked } ?? false)
        let ways = legEnds.map { DriveReceiptLogic.legWays(start: $0.start, ends: $0.ends) } ?? []
        let receipt = DriveReceiptLogic.receipt(drive, vehicle: vehicle, metric: NowFormat.usesMetric, parts: parts, share: mine, ways: ways,
                                                full: DriveReceiptLogic.isFull(parts, has: has), sample: sample, calendar: calendar)
        ReceiptShareSheet(model: receipt.model, says: receipt.says, fileName: DriveReceiptLogic.fileName(drive.startedAt, calendar: calendar),
                          previewTitle: "Drive receipt", title: "Share this drive", waiting: (parts.map || askPlaces) && !answered) {
            ShareChoices(parts: parts, has: has, missing: answered && !sample ? DriveReceiptLogic.missingSays(parts, share: mine, places: askPlaces) : nil,
                         drive: true) { p in
                parts = p
                ShareMemory.keep(p, .driveReceipt, userID: userID)
            }
            if let why = mine?.noMap {
                Text(why).themeText(.subline, color: Theme.textTertiary).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("share-no-map")
            }
        }
        .task(id: Ask(id: drive.id, places: askPlaces)) {
            guard !sample else { return }
            let got = await DriveReceiptLogic.load(state.client, drive: drive, places: askPlaces, previous: share)
            if !Task.isCancelled { share = got }
        }
        .task(id: drive.vehicleId) {
            guard !sample, let all = try? await state.client.vehicles() else { return }
            vehicle = all.first { $0.id == drive.vehicleId }?.model ?? ""
        }
    }
}
