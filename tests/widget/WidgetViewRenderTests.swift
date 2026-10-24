import Foundation
import SwiftUI
import AppKit
import WidgetKit

// Offscreen SwiftUI view verification, not a WidgetKit gallery/runtime test.
@main
struct WidgetViewRenderTests {
    @MainActor
    static func main() throws {
        _ = NSApplication.shared
        let directory = URL(fileURLWithPath: CommandLine.arguments[1])
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        for dark in [false, true] {
            for status in SyncStatus.allCases {
                let presentation = WidgetPresentation(status: status, projectCount: status == .notConfigured ? 0 : 3,
                    lastSuccessfulSync: status == .notConfigured ? nil : Date(timeIntervalSince1970: 1_792_838_520),
                    asOf: status == .unavailable ? Date(timeIntervalSince1970: 1_792_838_520) : nil)
                let content = DocNestWidgetView(entry: DocNestEntry(date: Date(), presentation: presentation))
                    .padding(16).frame(width: 170, height: 170)
                    .background(dark ? Color(nsColor: .darkGray) : Color(nsColor: .white))
                    .environment(\.colorScheme, dark ? .dark : .light)
                let renderer = ImageRenderer(content: content)
                renderer.scale = 2
                guard let image = renderer.nsImage, let tiff = image.tiffRepresentation,
                      let bitmap = NSBitmapImageRep(data: tiff), bitmap.pixelsWide == 340, bitmap.pixelsHigh == 340,
                      let png = bitmap.representation(using: .png, properties: [:]) else { fatalError("View rendering unavailable") }
                try png.write(to: directory.appendingPathComponent("\(dark ? "dark" : "light")-\(status.rawValue).png"))
            }
        }
        print("PASS: 16 offscreen Small-sized SwiftUI status views rendered in Light/Dark appearance (170pt, 2x). WidgetKit host validation remains separate.")
    }
}
