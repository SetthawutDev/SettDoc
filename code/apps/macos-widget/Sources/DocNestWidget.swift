import SwiftUI
import WidgetKit

struct DocNestEntry: TimelineEntry {
    let date: Date
    let presentation: WidgetPresentation
}

struct DocNestProvider: TimelineProvider {
    func placeholder(in context: Context) -> DocNestEntry {
        DocNestEntry(date: Date(), presentation: .unavailable)
    }
    private func snapshot() -> WidgetSnapshot? {
        guard let url = try? SharedSnapshotFile.container() else { return nil }
        return try? SharedSnapshotFile.read(from: url)
    }
    func getSnapshot(in context: Context, completion: @escaping (DocNestEntry) -> Void) {
        let now = Date()
        completion(DocNestEntry(date: now, presentation: snapshot()?.presentation(at: now) ?? .unavailable))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<DocNestEntry>) -> Void) {
        let now = Date(), value = snapshot()
        var dates = [now]
        if let value = value {
            if let expiry = WidgetSnapshot.date(value.validUntil), expiry > now { dates.append(expiry) }
            if let generated = WidgetSnapshot.date(value.generatedAt) {
                let historicalExpiry = generated.addingTimeInterval(86_400)
                if historicalExpiry > now { dates.append(historicalExpiry) }
            }
        }
        let entries = dates.sorted().map { date in
            DocNestEntry(date: date, presentation: value?.presentation(at: date) ?? .unavailable)
        }
        completion(Timeline(entries: entries, policy: .after(now.addingTimeInterval(900))))
    }
}

struct DocNestWidgetView: View {
    let entry: DocNestEntry
    @Environment(\.widgetRenderingMode) private var renderingMode
    private var statusColor: Color {
        guard renderingMode == .fullColor else { return .primary }
        switch entry.presentation.status {
        case .synced: return .green
        case .attention: return .orange
        case .error: return .red
        default: return .secondary
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("DocNest").font(.caption.weight(.semibold))
                Spacer(minLength: 4)
                Image(systemName: entry.presentation.status.symbol)
                    .foregroundStyle(statusColor).accessibilityHidden(true)
            }
            Spacer(minLength: 2)
            Text(entry.presentation.status.title).font(.title3.weight(.semibold))
                .lineLimit(1).minimumScaleFactor(0.75)
            if let count = entry.presentation.projectCount {
                Text("\(count) \(count == 1 ? "Project" : "Projects")").font(.caption)
            } else { Text("Projects unavailable").font(.caption) }
            Spacer(minLength: 2)
            if let last = entry.presentation.lastSuccessfulSync {
                HStack(spacing: 3) {
                    Text("Last sync")
                    Text(last, style: .time)
                }.font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            } else { Text("No successful sync").font(.caption2).foregroundStyle(.secondary) }
            if let asOf = entry.presentation.asOf {
                HStack(spacing: 3) { Text("As of"); Text(asOf, style: .time) }
                    .font(.caption2).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .containerBackground(.fill.tertiary, for: .widget)
        .widgetURL(WidgetBridgeConfiguration.openURL)
    }
}

#if !WIDGET_VIEW_TESTS
@main
#endif
struct DocNestWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: WidgetBridgeConfiguration.kind, provider: DocNestProvider()) { entry in
            DocNestWidgetView(entry: entry)
        }
        .configurationDisplayName("DocNest")
        .description("Synchronization status from DocNest.")
        .supportedFamilies([.systemSmall])
    }
}
