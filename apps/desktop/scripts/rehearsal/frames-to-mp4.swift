// Usage: swift frames-to-mp4.swift <frames folder of NNNNN.png> <out.mp4> [secondsPerFrame]
// Turns saved window pictures into a silent H.264 video (no screen-recording permission needed).
import AVFoundation
import AppKit

let args = CommandLine.arguments
guard args.count >= 3 else { print("usage: frames-to-mp4 <frames> <out.mp4> [secondsPerFrame]"); exit(2) }
let dir = args[1], out = args[2]
let per = args.count > 3 ? Double(args[3]) ?? 0.5 : 0.5
let files = try FileManager.default.contentsOfDirectory(atPath: dir).filter { $0.hasSuffix(".png") }.sorted()
guard let first = NSImage(contentsOfFile: dir + "/" + files[0]) else { print("no frames"); exit(1) }
let W = 1280, H = Int(Double(W) * Double(first.size.height) / Double(first.size.width)) / 2 * 2
try? FileManager.default.removeItem(atPath: out)
let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: out), fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: W, AVVideoHeightKey: H])
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32ARGB])
writer.add(input); writer.startWriting(); writer.startSession(atSourceTime: .zero)
let timescale: Int32 = 600
for (i, f) in files.enumerated() {
    guard let img = NSImage(contentsOfFile: dir + "/" + f), let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else { continue }
    var buf: CVPixelBuffer?
    CVPixelBufferCreate(nil, W, H, kCVPixelFormatType_32ARGB, nil, &buf)
    guard let pb = buf else { continue }
    CVPixelBufferLockBaseAddress(pb, [])
    let ctx = CGContext(data: CVPixelBufferGetBaseAddress(pb), width: W, height: H, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(pb), space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipFirst.rawValue)!
    ctx.draw(cg, in: CGRect(x: 0, y: 0, width: W, height: H))
    CVPixelBufferUnlockBaseAddress(pb, [])
    while !input.isReadyForMoreMediaData { Thread.sleep(forTimeInterval: 0.01) }
    adaptor.append(pb, withPresentationTime: CMTime(value: CMTimeValue(Double(i) * per * Double(timescale)), timescale: timescale))
}
input.markAsFinished()
let sem = DispatchSemaphore(value: 0)
writer.finishWriting { sem.signal() }
sem.wait()
print("wrote \(out): \(files.count) frames")
