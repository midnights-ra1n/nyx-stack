#!/usr/bin/env swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Draws the Nyx app icon from the SVG mark: an orange tile with a dark waveform on it.
// The mark stays opaque: iOS rejects nothing, but a transparent symbol turns into a hole
// in the Home Screen, which is not what the brand asks for.
let size = 1024
let s = CGFloat(size) / 64

guard let space = CGColorSpace(name: CGColorSpace.sRGB),
      let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: space,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
      ) else {
    FileHandle.standardError.write(Data("cannot create context\n".utf8))
    exit(1)
}

func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
    CGPoint(x: x * s, y: (64 - y) * s)
}

let colors = [
    CGColor(srgbRed: 0.949, green: 0.596, blue: 0.373, alpha: 1),
    CGColor(srgbRed: 0.745, green: 0.404, blue: 0.196, alpha: 1),
] as CFArray
if let gradient = CGGradient(colorsSpace: space, colors: colors, locations: [0, 1]) {
    ctx.drawLinearGradient(
        gradient,
        start: CGPoint(x: 0, y: CGFloat(size)),
        end: CGPoint(x: CGFloat(size), y: 0),
        options: []
    )
}

// A soft sheen, as on the mark: light at the top, a shadow at the bottom.
let sheen = [
    CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.20),
    CGColor(srgbRed: 1, green: 1, blue: 1, alpha: 0.0),
    CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.13),
] as CFArray
if let gradient = CGGradient(colorsSpace: space, colors: sheen, locations: [0, 0.55, 1]) {
    ctx.drawLinearGradient(
        gradient,
        start: CGPoint(x: 0, y: CGFloat(size)),
        end: CGPoint(x: 0, y: 0),
        options: []
    )
}

// The waveform, drawn in the dark slate of the interface on top of the orange tile.
ctx.setBlendMode(.normal)
ctx.setLineWidth(5 * s)
ctx.setLineCap(.round)
ctx.setLineJoin(.round)
ctx.setStrokeColor(CGColor(srgbRed: 0.043, green: 0.059, blue: 0.082, alpha: 1))
ctx.beginPath()
ctx.move(to: point(10, 36))
ctx.addLine(to: point(21, 36))
ctx.addLine(to: point(27, 19))
ctx.addLine(to: point(35, 47))
ctx.addLine(to: point(40, 32))
ctx.addLine(to: point(46, 32))
ctx.strokePath()
ctx.fillEllipse(in: CGRect(x: (55 - 3.5) * s, y: (64 - 32 - 3.5) * s, width: 7 * s, height: 7 * s))
ctx.setBlendMode(.normal)

guard let image = ctx.makeImage() else {
    FileHandle.standardError.write(Data("cannot make image\n".utf8))
    exit(1)
}

let output = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "AppIcon.png"
let url = URL(fileURLWithPath: output)
guard let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
    FileHandle.standardError.write(Data("cannot write \(output)\n".utf8))
    exit(1)
}
CGImageDestinationAddImage(destination, image, nil)
guard CGImageDestinationFinalize(destination) else {
    FileHandle.standardError.write(Data("cannot finalize \(output)\n".utf8))
    exit(1)
}
print("wrote \(output)")
