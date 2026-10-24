import Foundation

enum SyncStatus: String, Codable, CaseIterable {
    case synced, syncing, attention, error, paused
    case notSynced = "not_synced", notConfigured = "not_configured", unavailable

    var title: String {
        switch self {
        case .synced: return "Synced"
        case .syncing: return "Syncing"
        case .attention: return "Attention"
        case .error: return "Error"
        case .paused: return "Paused"
        case .notSynced: return "Not Synced"
        case .notConfigured: return "Not Configured"
        case .unavailable: return "Unavailable"
        }
    }
    var symbol: String {
        switch self {
        case .synced: return "checkmark.circle.fill"
        case .syncing: return "arrow.triangle.2.circlepath"
        case .attention: return "exclamationmark.triangle.fill"
        case .error: return "xmark.circle.fill"
        case .paused: return "pause.circle.fill"
        case .notSynced: return "arrow.down.circle"
        case .notConfigured: return "folder"
        case .unavailable: return "questionmark.circle"
        }
    }
}

enum WidgetDataError: Error { case invalid, unavailable }

struct WidgetSnapshot: Codable {
    let schemaVersion: Int
    let status: SyncStatus
    let projectCount: Int?
    let lastSuccessfulSyncAt: String?
    let generatedAt: String
    let validUntil: String
    let applicationState: String

    static func date(_ value: String) -> Date? {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        guard let date = format.date(from: value), format.string(from: date) == value else { return nil }
        return date
    }

    static func decode(_ data: Data) throws -> WidgetSnapshot {
        guard data.count <= 4096,
              let object = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              Set(object.keys) == Set(["schemaVersion", "status", "projectCount", "lastSuccessfulSyncAt", "generatedAt", "validUntil", "applicationState"])
        else { throw WidgetDataError.invalid }
        let snapshot = try JSONDecoder().decode(WidgetSnapshot.self, from: data)
        guard snapshot.schemaVersion == 1,
              let generated = date(snapshot.generatedAt), let valid = date(snapshot.validUntil),
              abs(valid.timeIntervalSince(generated) - 300) < 0.001,
              ["running", "closed"].contains(snapshot.applicationState),
              snapshot.projectCount.map({ $0 >= 0 && $0 <= 9_007_199_254_740_991 }) ?? (snapshot.status == .unavailable)
        else { throw WidgetDataError.invalid }
        if let successful = snapshot.lastSuccessfulSyncAt {
            guard let successfulDate = date(successful), successfulDate <= generated,
                  snapshot.projectCount.map({ $0 > 0 }) == true else { throw WidgetDataError.invalid }
        }
        if snapshot.status == .synced && (snapshot.lastSuccessfulSyncAt == nil || snapshot.projectCount.map({ $0 > 0 }) != true) { throw WidgetDataError.invalid }
        if snapshot.status == .notConfigured && (snapshot.projectCount != 0 || snapshot.lastSuccessfulSyncAt != nil) { throw WidgetDataError.invalid }
        if snapshot.applicationState == "closed" && snapshot.status == .syncing { throw WidgetDataError.invalid }
        return snapshot
    }

    func presentation(at date: Date) -> WidgetPresentation {
        guard let generated = Self.date(generatedAt), let valid = Self.date(validUntil),
              generated <= date.addingTimeInterval(60) else { return .unavailable }
        let expired = date >= valid
        let tooOld = date.timeIntervalSince(generated) >= 86_400
        return WidgetPresentation(status: tooOld || (expired && status == .syncing) ? .unavailable : status,
            projectCount: projectCount, lastSuccessfulSync: lastSuccessfulSyncAt.flatMap(Self.date),
            asOf: expired || applicationState == "closed" ? generated : nil)
    }
}

struct WidgetPresentation {
    let status: SyncStatus
    let projectCount: Int?
    let lastSuccessfulSync: Date?
    let asOf: Date?
    static let unavailable = WidgetPresentation(status: .unavailable, projectCount: nil, lastSuccessfulSync: nil, asOf: nil)
}
