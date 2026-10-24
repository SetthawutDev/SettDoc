import Foundation
import Darwin

// Linked only into the publisher helper and native tests, never the extension.
enum AtomicSnapshotWriter {
    static func publish(_ data: Data, to url: URL) throws {
        _ = try WidgetSnapshot.decode(data)
        let parent = try SharedSnapshotFile.directory(url)
        defer { close(parent) }
        var existing = stat()
        if fstatat(parent, SharedSnapshotFile.name, &existing, AT_SYMLINK_NOFOLLOW) == 0 {
            guard existing.st_mode & S_IFMT == S_IFREG, existing.st_uid == geteuid(), existing.st_nlink == 1 else { throw WidgetDataError.invalid }
        } else if errno != ENOENT { throw WidgetDataError.unavailable }
        let temporary = ".widget-status-\(UUID().uuidString)"
        let descriptor = openat(parent, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { throw WidgetDataError.unavailable }
        defer { close(descriptor); unlinkat(parent, temporary, 0) }
        try data.withUnsafeBytes { bytes in
            var offset = 0
            while offset < bytes.count {
                let count = Darwin.write(descriptor, bytes.baseAddress!.advanced(by: offset), bytes.count - offset)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { throw WidgetDataError.unavailable }
                offset += count
            }
        }
        guard fsync(descriptor) == 0,
              renameat(parent, temporary, parent, SharedSnapshotFile.name) == 0,
              fsync(parent) == 0 else { throw WidgetDataError.unavailable }
    }
}
