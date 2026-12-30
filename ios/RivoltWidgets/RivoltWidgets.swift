import SwiftUI
import WidgetKit

@main
struct RivoltWidgets: WidgetBundle {
    /// Geist, bundled in the extension too (OFL.txt ships with it).
    init() { Theme.registerFonts() }

    var body: some Widget {
        NowWidget()
    }
}

/// What charging cost, on the home screen and the lock screen. Read-only. The kind is the one earlier versions
/// used for charge and range, so a widget already placed becomes this one.
struct NowWidget: Widget {
    let kind = "dev.rivolt.widget.now"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: NowProvider()) { entry in
            NowWidgetEntryView(entry: entry)
                // The web's Now hero on the home screen; the lock screen draws its own (tinted) background.
                .containerBackground(for: .widget) { NowWidgetBackground() }
        }
        .configurationDisplayName("Charging cost")
        .description("What charging cost this month, and your last charge.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct NowProvider: TimelineProvider {
    func placeholder(in context: Context) -> NowEntry {
        NowEntry(date: .now, content: .data(.sample))
    }

    func getSnapshot(in context: Context, completion: @escaping (NowEntry) -> Void) {
        // The gallery shows made-up numbers; anywhere else, what was last known.
        if context.isPreview {
            completion(NowEntry(date: .now, content: .data(.sample)))
        } else {
            let content = WidgetStore().snapshot.map(WidgetContent.data) ?? .unavailable
            completion(NowEntry(date: .now, content: content, proLocked: WidgetStore().proLocked))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<NowEntry>) -> Void) {
        Task {
            let store = WidgetStore()
            let now = Date()
            let outcome = await WidgetFetch.load(store: store, clock: now)
            let content = WidgetResolver.resolve(outcome, store: store)
            completion(Timeline(entries: WidgetTimelineBuilder.entries(content, at: now, proLocked: store.proLocked),
                                policy: .after(WidgetTimelineBuilder.nextRefresh(at: now))))
        }
    }
}
