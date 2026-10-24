import Foundation
import Security
import Darwin

enum WidgetBridgeConfiguration {
    static let kind = "DocNestSmall"
    static var group: String? { Bundle.main.object(forInfoDictionaryKey: "DocNestAppGroupIdentifier") as? String }
    static var openURL: URL? { (Bundle.main.object(forInfoDictionaryKey: "DocNestOpenURL") as? String).flatMap(URL.init(string:)) }
}

enum SharedSnapshotFile {
    static let name = "widget-status-v1.json"

    static func container() throws -> URL {
        guard let group = WidgetBridgeConfiguration.group, !group.contains("$"),
              let task = SecTaskCreateFromSelf(nil),
              let groups = SecTaskCopyValueForEntitlement(task, "com.apple.security.application-groups" as CFString, nil) as? [String],
              groups.contains(group),
              let url = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
        else { throw WidgetDataError.unavailable }
        return url
    }

    static func directory(_ url: URL) throws -> Int32 {
        let descriptor = open(url.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw WidgetDataError.unavailable }
        var info = stat()
        guard fstat(descriptor, &info) == 0, info.st_uid == geteuid() else {
            close(descriptor); throw WidgetDataError.unavailable
        }
        return descriptor
    }

    static func read(from url: URL) throws -> WidgetSnapshot {
        let parent = try directory(url)
        defer { close(parent) }
        let descriptor = openat(parent, name, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard descriptor >= 0 else { throw WidgetDataError.unavailable }
        defer { close(descriptor) }
        var info = stat()
        guard fstat(descriptor, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG,
              info.st_uid == geteuid(), info.st_nlink == 1, info.st_mode & 0o077 == 0,
              info.st_size > 0, info.st_size <= 4096 else { throw WidgetDataError.invalid }
        let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: false)
        guard let data = try handle.read(upToCount: 4097) else { throw WidgetDataError.invalid }
        return try WidgetSnapshot.decode(data)
    }
}
