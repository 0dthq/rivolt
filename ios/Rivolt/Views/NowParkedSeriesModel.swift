import Foundation
import Observation

/// The last 24 hours of the parked truck's battery for the Now card (design_preview key now_parked_graph): stored rows only (no Rivian call),
/// read again every minute by the caller while the screen is up; nothing is kept past the screen. A failed read keeps what was there; an older
/// server without the endpoint (or a series with no line to draw) leaves the card as it was.
@MainActor
@Observable
final class NowParkedSeriesModel {
    static let refresh: TimeInterval = 60

    /// How long the chip waits for the first answer before it shows the state's own parked time.
    static let chipWait: Duration = .seconds(3)

    /// The truck counts as driven once its odometer moved more than this (the web's rule).
    static let droveKm = 0.5

    private(set) var series: ParkedSeries?
    /// True once a read has answered or failed for this truck: until then the card holds the graph's place.
    private(set) var settled = false
    /// The chip's own wait, which starts over whenever the screen comes back: until a read answers it shows no parked time, so it never shows an
    /// outdated one and never changes by hours as the series arrives.
    private enum Chip { case waiting, answered, failed }
    private var chip = Chip.waiting
    /// The odometer when the screen left the front.
    private var leftAtKm: Double?
    /// The truck the series (and the wait) belongs to: another truck starts over.
    private(set) var vehicleID: String?

    func load(source: some ParkedSeriesSource, vehicleID: String, zone: String = TimeZone.current.identifier) async {
        if self.vehicleID != vehicleID { clear() }
        self.vehicleID = vehicleID
        do {
            let answer = try await source.parkedSeries(vehicleID: vehicleID, tz: zone)
            if Task.isCancelled { return }
            apply(answer)
            settled = true
            chip = .answered
            leftAtKm = nil
        } catch {
            if Task.isCancelled { return }
            settled = true
            if chip == .waiting { chip = .failed }
        }
    }

    /// The app or the tab left the front: the graph stays, the parked time waits for the next answer.
    func pause(odometerKm: Double?) {
        if chip != .waiting || leftAtKm == nil { leftAtKm = odometerKm.flatMap { $0 > 0 ? $0 : nil } }
        chip = .waiting
    }

    /// The truck's odometer as just read. A truck that drove while the screen was away is parked anew, so the graph from before goes; one that
    /// was read since then is already the new one.
    func odometer(_ km: Double?) {
        guard chip != .answered, let left = leftAtKm, let km, km > 0, abs(km - left) > Self.droveKm else { return }
        series = nil
        settled = chip == .failed
        leftAtKm = nil
    }

    /// This truck's series, never another's.
    func series(for id: String) -> ParkedSeries? { vehicleID == id ? series : nil }

    /// Nothing has answered for this truck yet: the card holds the graph's place.
    func awaits(_ id: String) -> Bool { vehicleID != id || !settled }

    /// The parked time the chip shows: the series' once it is this truck's, none while the read is out (until `late`), else the state's own.
    func chipSince(vehicleID id: String?, state: Date?, late: Bool) -> Date? {
        let mine = vehicleID == id
        if mine, chip == .answered, let since = series?.parkedSince { return since }
        return (mine && chip != .waiting) || late ? state : nil
    }

    /// The same for an asleep truck: the start of the open sleep in the series (no time when that sleep began before the window); the state's own
    /// time only when the series has no open sleep.
    func chipAsleepSince(vehicleID id: String?, state: Date?, late: Bool) -> Date? {
        let mine = vehicleID == id
        if mine, chip == .answered, let s = series, let open = NowParkedGraphModel.openSleepSince(s) { return open }
        return (mine && chip != .waiting) || late ? state : nil
    }

    func apply(_ s: ParkedSeries?) { series = NowParkedGraphModel.drawable(s) ? s : nil }

    func clear() { series = nil; settled = false; vehicleID = nil; chip = .waiting; leftAtKm = nil }
}
