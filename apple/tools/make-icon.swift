#!/usr/bin/env swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Draws the Nyx app icon: a #0e1319 tile carrying two offset half-capsules on the diagonal,
// in the accent orange #e38b4f. Same geometry as nyx-app-icon.svg and NyxMark (GlassKit.swift).
// The image stays opaque and square: iOS applies the rounded mask itself.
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

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
    CGColor(
        srgbRed: CGFloat((hex >> 16) & 0xFF) / 255,
        green: CGFloat((hex >> 8) & 0xFF) / 255,
        blue: CGFloat(hex & 0xFF) / 255,
        alpha: alpha
    )
}

ctx.setFillColor(color(0x0E1319))
ctx.fill(CGRect(x: 0, y: 0, width: size, height: size))

// SVG space from here: 64 units, y growing downwards.
ctx.translateBy(x: 0, y: CGFloat(size))
ctx.scaleBy(x: s, y: -s)
ctx.translateBy(x: 32, y: 32)
ctx.scaleBy(x: 0.85, y: 0.85)
ctx.rotate(by: -.pi / 4)

// Each half: a quarter-round end, a flat side along the gap, a 45° cut at the other end.
let glyph = CGMutablePath()
glyph.move(to: CGPoint(x: -14, y: -2))
glyph.addRelativeArc(center: CGPoint(x: -3, y: -2), radius: 11, startAngle: .pi, delta: .pi / 2)
glyph.addLine(to: CGPoint(x: 16, y: -13))
glyph.addLine(to: CGPoint(x: 27, y: -2))
glyph.closeSubpath()
glyph.addPath(glyph, transform: CGAffineTransform(rotationAngle: .pi))

let orange = color(0xE38B4F)
ctx.setFillColor(orange)
ctx.setStrokeColor(orange)
ctx.setLineWidth(1.5)
ctx.setLineJoin(.round)
ctx.addPath(glyph)
ctx.drawPath(using: .fillStroke)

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
