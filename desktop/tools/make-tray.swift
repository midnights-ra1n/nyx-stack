#!/usr/bin/env swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Draws the tray icons: the Nyx glyph alone, without its tile, on a transparent square.
// Same geometry as apple/tools/make-icon.swift, a little larger so it fills a menu bar slot.
//   tray-color.png  the accent orange
//   tray-dark.png   black: the macOS template image, and light Windows/Linux panels
//   tray-light.png  white: dark Windows/Linux panels
// Run from desktop/: swift tools/make-tray.swift src-tauri/icons
let size = 64
let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."

func draw(_ name: String, _ rgb: UInt32) {
    let space = CGColorSpace(name: CGColorSpace.sRGB)!
    let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0,
                        space: space, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    let color = CGColor(srgbRed: CGFloat((rgb >> 16) & 0xFF) / 255, green: CGFloat((rgb >> 8) & 0xFF) / 255,
                        blue: CGFloat(rgb & 0xFF) / 255, alpha: 1)
    let s = CGFloat(size) / 64
    ctx.translateBy(x: 0, y: CGFloat(size))
    ctx.scaleBy(x: s, y: -s)
    ctx.translateBy(x: 32, y: 32)
    ctx.scaleBy(x: 1.12, y: 1.12)
    ctx.rotate(by: -.pi / 4)
    let glyph = CGMutablePath()
    glyph.move(to: CGPoint(x: -14, y: -2))
    glyph.addRelativeArc(center: CGPoint(x: -3, y: -2), radius: 11, startAngle: .pi, delta: .pi / 2)
    glyph.addLine(to: CGPoint(x: 16, y: -13))
    glyph.addLine(to: CGPoint(x: 27, y: -2))
    glyph.closeSubpath()
    glyph.addPath(glyph, transform: CGAffineTransform(rotationAngle: .pi))
    ctx.setFillColor(color)
    ctx.setStrokeColor(color)
    ctx.setLineWidth(1.5)
    ctx.setLineJoin(.round)
    ctx.addPath(glyph)
    ctx.drawPath(using: .fillStroke)
    let url = URL(fileURLWithPath: out).appendingPathComponent(name)
    let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, ctx.makeImage()!, nil)
    guard CGImageDestinationFinalize(dest) else { fatalError("cannot write \(url.path)") }
    print("wrote \(url.path)")
}

draw("tray-color.png", 0xE38B4F)
draw("tray-dark.png", 0x000000)
draw("tray-light.png", 0xFFFFFF)
