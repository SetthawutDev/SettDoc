import Foundation
import AppKit
import Darwin

struct Fixture: Decodable { let name: String; let raw: String; let valid: Bool }

@main
struct NativeSnapshotTests {
    static func require(_ condition: Bool, _ label: String) {
        if !condition { fatalError("FAIL: \(label)") }
    }
    static func rejects(_ label: String, _ operation: () throws -> Void) {
        do { try operation(); fatalError("FAIL: accepted \(label)") } catch { }
    }
    static func main() throws {
        let fixtures = try JSONDecoder().decode([Fixture].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
        for fixture in fixtures {
            let decoded = try? WidgetSnapshot.decode(Data(fixture.raw.utf8))
            require((decoded != nil) == fixture.valid, "schema parity: \(fixture.name)")
        }
        let data = Data(fixtures.first(where: { $0.name == "synced" })!.raw.utf8)
        let success = try WidgetSnapshot.decode(data)
        let generated = WidgetSnapshot.date(success.generatedAt)!
        require(success.presentation(at: generated).status == .synced, "fresh success")
        require(success.presentation(at: generated.addingTimeInterval(301)).asOf != nil, "historical label")
        require(success.presentation(at: generated.addingTimeInterval(86_400)).status == .unavailable, "outdated state")
        require(success.presentation(at: generated.addingTimeInterval(-120)).status == .unavailable, "future snapshot")
        let syncing = try WidgetSnapshot.decode(Data(fixtures.first(where: { $0.name == "syncing" })!.raw.utf8))
        require(syncing.presentation(at: generated.addingTimeInterval(300)).status == .unavailable, "crash expires syncing")
        let closed = try WidgetSnapshot.decode(Data(fixtures.first(where: { $0.name == "closed" })!.raw.utf8))
        require(closed.presentation(at: generated).asOf != nil, "closed application is not live")
        for status in SyncStatus.allCases {
            require(!status.title.isEmpty, "status label")
            require(NSImage(systemSymbolName: status.symbol, accessibilityDescription: nil) != nil, "SF Symbol")
        }

        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("docnest-widget-native-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? FileManager.default.removeItem(at: directory) }
        let file = directory.appendingPathComponent(SharedSnapshotFile.name)
        rejects("missing snapshot") { _ = try SharedSnapshotFile.read(from: directory) }
        try AtomicSnapshotWriter.publish(data, to: directory)
        require(try SharedSnapshotFile.read(from: directory).status == .synced, "atomic publication round trip")
        let permissions = try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as! NSNumber
        require(permissions.intValue == 0o600, "private permissions")
        rejects("invalid publication") { try AtomicSnapshotWriter.publish(Data("{}".utf8), to: directory) }
        require(try Data(contentsOf: file) == data, "invalid publication preserves prior state")
        let second = Data(fixtures.first(where: { $0.name == "syncing" })!.raw.utf8)
        for index in 0..<50 {
            try AtomicSnapshotWriter.publish(index % 2 == 0 ? second : data, to: directory)
            let snapshot = try SharedSnapshotFile.read(from: directory)
            require([.synced, .syncing].contains(snapshot.status), "no partial JSON")
        }
        require(try FileManager.default.contentsOfDirectory(atPath: directory.path).count == 1, "no staging debris")
        try FileManager.default.removeItem(at: file)
        let outside = directory.appendingPathComponent("outside.json")
        try data.write(to: outside)
        try FileManager.default.createSymbolicLink(at: file, withDestinationURL: outside)
        rejects("symlink read") { _ = try SharedSnapshotFile.read(from: directory) }
        rejects("symlink publication") { try AtomicSnapshotWriter.publish(second, to: directory) }
        require(try Data(contentsOf: outside) == data, "symlink destination preserved")
        try FileManager.default.removeItem(at: file)
        try FileManager.default.linkItem(at: outside, to: file)
        rejects("hardlink read") { _ = try SharedSnapshotFile.read(from: directory) }
        rejects("hardlink publication") { try AtomicSnapshotWriter.publish(second, to: directory) }
        require(WidgetBridgeConfiguration.group == "TESTTEAM01.fixture-only", "embedded fixture configuration")
        // Configured compile-only binaries still have no App Group entitlement.
        rejects("unsigned group access") { _ = try SharedSnapshotFile.container() }
        print("PASS: \(fixtures.count) shared-schema fixtures; freshness, lifecycle, symbols, atomic writes, privacy, symlink/hardlink rejection and unsigned-container denial")
    }
}
