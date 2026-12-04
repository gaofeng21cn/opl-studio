import AppKit
import Foundation

let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let assets = root.appendingPathComponent("assets/branding")
guard let artwork = NSImage(contentsOf: assets.appendingPathComponent("opl-studio-artwork.png")),
      let artworkCG = artwork.cgImage(forProposedRect: nil, context: nil, hints: nil),
      let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 1024,
                                    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true,
                                    isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
      let context = NSGraphicsContext(bitmapImageRep: bitmap) else {
    fatalError("Unable to load application icon artwork")
}

func hasTransparentCorners(_ cg: CGImage) -> Bool {
    let w = cg.width, h = cg.height
    var buf = [UInt8](repeating: 0, count: w * h * 4)
    guard let ctx = CGContext(
        data: &buf, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return false }
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
    return buf[3] == 0 && buf[(w - 1) * 4 + 3] == 0 && buf[((h - 1) * w) * 4 + 3] == 0 && buf[(h * w - 1) * 4 + 3] == 0
}

NSGraphicsContext.saveGraphicsState()
NSGraphicsContext.current = context
context.imageInterpolation = .high
NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: 1024, height: 1024).fill(using: .copy)

let sourceTile = NSRect(x: 0, y: 0, width: artwork.size.width, height: artwork.size.height)
if hasTransparentCorners(artworkCG) {
    artwork.draw(in: NSRect(x: 0, y: 0, width: 1024, height: 1024), from: sourceTile, operation: .sourceOver, fraction: 1)
} else {
    let tile = NSRect(x: 100, y: 100, width: 824, height: 824)
    NSBezierPath(roundedRect: tile, xRadius: 185.4, yRadius: 185.4).addClip()
    artwork.draw(in: tile, from: sourceTile, operation: .sourceOver, fraction: 1)
}
NSGraphicsContext.restoreGraphicsState()

guard let png = bitmap.representation(using: .png, properties: [:]) else {
    fatalError("Unable to encode application icon")
}
try png.write(to: assets.appendingPathComponent("opl-studio.png"))

for (x, y) in [(0, 0), (1023, 0), (0, 1023), (1023, 1023), (512, 0), (96, 96)] {
    precondition(bitmap.colorAt(x: x, y: y)!.alphaComponent == 0, "Icon canvas must be transparent outside the 824x824 squircle")
}
for (x, y) in [(512, 512), (240, 240), (784, 784)] {
    precondition(bitmap.colorAt(x: x, y: y)!.alphaComponent == 1, "Icon artwork must remain opaque inside the squircle")
}

let temporary = FileManager.default.temporaryDirectory.appendingPathComponent("opl-icon-\(UUID().uuidString)")
let iconset = temporary.appendingPathComponent("opl-studio.iconset")
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: temporary) }

func runStatus(_ command: String, _ arguments: [String]) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: command)
    process.arguments = arguments
    process.standardOutput = FileHandle.nullDevice
    process.standardError = FileHandle.nullDevice
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}

for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let name = "icon_\(size)x\(size)\(scale == 2 ? "@2x" : "").png"
        let code = try runStatus("/usr/bin/sips", ["-z", String(size * scale), String(size * scale),
                                                   assets.appendingPathComponent("opl-studio.png").path,
                                                   "--out", iconset.appendingPathComponent(name).path])
        precondition(code == 0, "Icon resize failed: sips")
    }
}

let icnsURL = assets.appendingPathComponent("opl-studio.icns")
if (try runStatus("/usr/bin/iconutil", ["-c", "icns", iconset.path, "-o", icnsURL.path])) != 0 {
    func appendBE(_ data: inout Data, _ v: UInt32) {
        var be = v.bigEndian
        withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
    }
    let entries: [(String, String)] = [
        ("icp4", "icon_16x16.png"), ("ic11", "icon_16x16@2x.png"),
        ("icp5", "icon_32x32.png"), ("ic12", "icon_32x32@2x.png"),
        ("ic07", "icon_128x128.png"), ("ic13", "icon_128x128@2x.png"),
        ("ic08", "icon_256x256.png"), ("ic14", "icon_256x256@2x.png"),
        ("ic09", "icon_512x512.png"), ("ic10", "icon_512x512@2x.png")
    ]
    var body = Data()
    for (tag, file) in entries {
        let chunk = try Data(contentsOf: iconset.appendingPathComponent(file))
        body.append(contentsOf: tag.utf8)
        appendBE(&body, UInt32(8 + chunk.count))
        body.append(chunk)
    }
    var icns = Data()
    icns.append(contentsOf: "icns".utf8)
    appendBE(&icns, UInt32(8 + body.count))
    icns.append(body)
    try icns.write(to: icnsURL)
}
print("Built 1024px RGBA application icon (824x824 optical grid) and all macOS ICNS sizes with transparent margins.")
