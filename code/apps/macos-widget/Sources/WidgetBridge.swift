import Foundation
import WidgetKit
import Darwin

@main
struct WidgetBridge {
    static func main() {
        do {
            guard CommandLine.arguments.count == 1 else { throw WidgetDataError.invalid }
            var data = Data()
            while let part = try FileHandle.standardInput.read(upToCount: 4097 - data.count), !part.isEmpty {
                data.append(part)
                guard data.count <= 4096 else { throw WidgetDataError.invalid }
            }
            _ = try WidgetSnapshot.decode(data)
            try AtomicSnapshotWriter.publish(data, to: SharedSnapshotFile.container())
            WidgetCenter.shared.reloadTimelines(ofKind: WidgetBridgeConfiguration.kind)
        } catch {
            // Never log incoming JSON or container paths.
            FileHandle.standardError.write(Data("Widget bridge unavailable.\n".utf8))
            exit(1)
        }
    }
}
