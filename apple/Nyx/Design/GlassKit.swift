import SwiftUI

// MARK: - Mark

/// The Nyx logo, as on the app icon: two offset half-capsules on the diagonal, in the accent
/// orange on a #0e1319 tile. Same geometry as nyx-app-icon.svg and apple/tools/make-icon.swift.
struct NyxMark: View {
    var size: CGFloat = 64

    private var s: CGFloat { size / 64 }

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .fill(Color(hex: 0x0E1319))
            RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
                .strokeBorder(.white.opacity(0.08), lineWidth: s * 1.5)
            Glyph().fill(Color(hex: 0xE38B4F))
            Glyph().stroke(Color(hex: 0xE38B4F), style: StrokeStyle(lineWidth: s * 1.275, lineJoin: .round))
        }
        .compositingGroup()
        .frame(width: size, height: size)
        .accessibilityLabel("Nyx")
    }
}

/// The two halves, drawn flat along the gap, then turned 45° about the centre of the tile.
private struct Glyph: Shape {
    func path(in rect: CGRect) -> Path {
        let s = rect.width / 64
        var half = Path()
        half.move(to: CGPoint(x: -14, y: -2))
        half.addRelativeArc(center: CGPoint(x: -3, y: -2), radius: 11, startAngle: .radians(.pi), delta: .radians(.pi / 2))
        half.addLine(to: CGPoint(x: 16, y: -13))
        half.addLine(to: CGPoint(x: 27, y: -2))
        half.closeSubpath()
        var both = half
        both.addPath(half, transform: CGAffineTransform(rotationAngle: .pi))
        let place = CGAffineTransform(translationX: rect.minX + 32 * s, y: rect.minY + 32 * s)
            .scaledBy(x: 0.85 * s, y: 0.85 * s)
            .rotated(by: -.pi / 4)
        return both.applying(place)
    }
}

// MARK: - Type

/// A system font at `size` points for the default text size, scaled with the reader's
/// Dynamic Type setting like the text styles are.
struct ScaledFont: ViewModifier {
    @ScaledMetric private var size: CGFloat
    var weight: Font.Weight
    var design: Font.Design

    init(size: CGFloat, weight: Font.Weight, design: Font.Design) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
        self.weight = weight
        self.design = design
    }

    func body(content: Content) -> some View {
        content.font(.system(size: size, weight: weight, design: design))
    }
}

extension View {
    func scaledFont(size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(ScaledFont(size: size, weight: weight, design: design))
    }
}

// MARK: - Surfaces

/// The surface every block of content sits on: flat, as on the web. Liquid Glass is kept for
/// the system's own controls (tab bar, toolbar), never inside a page.
struct Surface: ViewModifier {
    var radius: CGFloat
    var fill: Color = NyxColor.surface

    func body(content: Content) -> some View {
        content
            .background(fill, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: radius, style: .continuous)
                    .strokeBorder(NyxColor.line, lineWidth: 1)
                    .allowsHitTesting(false)
            }
    }
}

extension View {
    func surface(radius: CGFloat = NyxMetrics.radius, fill: Color = NyxColor.surface) -> some View {
        modifier(Surface(radius: radius, fill: fill))
    }
}

/// The two buttons of the pages: filled in the accent, or a quiet raised one.
struct NyxButtonStyle: ButtonStyle {
    var prominent: Bool
    @Environment(\.controlSize) private var controlSize
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        let large = controlSize == .large || controlSize == .extraLarge
        configuration.label
            .scaledFont(size: large ? 14 : 13, weight: .semibold)
            .foregroundStyle(prominent ? NyxColor.accentInk : NyxColor.fg)
            .padding(.horizontal, large ? 18 : 14)
            .padding(.vertical, large ? 13 : 9)
            .frame(minHeight: 44)
            .background(
                prominent ? NyxColor.accent : NyxColor.raised,
                in: RoundedRectangle(cornerRadius: large ? 14 : 12, style: .continuous)
            )
            .opacity(isEnabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
            .contentShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
    }
}

extension ButtonStyle where Self == NyxButtonStyle {
    static var nyxPrimary: NyxButtonStyle { NyxButtonStyle(prominent: true) }
    static var nyxSecondary: NyxButtonStyle { NyxButtonStyle(prominent: false) }
}

// MARK: - Card

/// A block of a page, with an optional title row.
struct Card<Content: View>: View {
    var title: String?
    var icon: String?
    var tint: Color = NyxColor.accent
    var padding: CGFloat = 16
    var radius: CGFloat = NyxMetrics.radius
    var trailing: AnyView?
    @ViewBuilder var content: () -> Content

    init(
        title: String? = nil,
        icon: String? = nil,
        tint: Color = NyxColor.accent,
        padding: CGFloat = 16,
        radius: CGFloat = NyxMetrics.radius,
        trailing: AnyView? = nil,
        @ViewBuilder content: @escaping () -> Content
    ) {
        self.title = title
        self.icon = icon
        self.tint = tint
        self.padding = padding
        self.radius = radius
        self.trailing = trailing
        self.content = content
    }

    var body: some View {
        // A list card (no padding) keeps its header off the edge; its rows bring their own room.
        let flush = padding == 0
        VStack(alignment: .leading, spacing: flush ? 4 : 14) {
            if title != nil || trailing != nil {
                HStack(spacing: 10) {
                    if let icon {
                        Image(systemName: icon)
                            .scaledFont(size: 13, weight: .semibold)
                            .foregroundStyle(tint)
                            .frame(width: 26, height: 26)
                            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    if let title {
                        Text(title)
                            .scaledFont(size: 15, weight: .semibold)
                            .foregroundStyle(NyxColor.fg)
                            .accessibilityAddTraits(.isHeader)
                    }
                    Spacer(minLength: 8)
                    trailing
                }
                .padding(.horizontal, flush ? 16 : 0)
                .padding(.top, flush ? 16 : 0)
            }
            content()
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .surface(radius: radius)
    }
}

// MARK: - Status

struct StatusDot: View {
    var level: NyxLevel
    var size: CGFloat = 8

    var body: some View {
        Circle()
            .fill(level.color)
            .frame(width: size, height: size)
            .accessibilityLabel(level.label)
    }
}

struct StatusPill: View {
    var level: NyxLevel
    var text: String?

    var body: some View {
        HStack(spacing: 6) {
            StatusDot(level: level, size: 6)
            Text(text ?? level.label)
                .scaledFont(size: 11, weight: .semibold)
                .foregroundStyle(level.color)
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 5)
        .background(level.soft, in: Capsule())
        .overlay(Capsule().strokeBorder(level.color.opacity(0.22), lineWidth: 1))
    }
}

// MARK: - Numbers

struct StatTile: View {
    var label: String
    var value: String
    var sub: String?
    var icon: String
    var level: NyxLevel = .ok
    var tint: Color = NyxColor.accent

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Image(systemName: icon)
                    .scaledFont(size: 12, weight: .semibold)
                    .foregroundStyle(tint)
                    .frame(width: 26, height: 26)
                    .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                Spacer()
                StatusDot(level: level, size: 6)
            }
            Text(value)
                .scaledFont(size: 27, weight: .semibold, design: .rounded)
                .foregroundStyle(NyxColor.fg)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            VStack(alignment: .leading, spacing: 2) {
                Text(label)
                    .scaledFont(size: 12, weight: .medium)
                    .foregroundStyle(NyxColor.fg2)
                if let sub {
                    Text(sub)
                        .scaledFont(size: 11)
                        .foregroundStyle(level == .ok ? NyxColor.fg3 : level.color)
                        .lineLimit(1)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .surface()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label) : \(value)\(sub.map { ", \($0)" } ?? "")")
    }
}

/// A slim usage bar, in the colour of its level.
struct UsageBar: View {
    var value: Double?
    var tint: Color?
    var height: CGFloat = 6

    private var v: Double { min(max(value ?? 0, 0), 100) }
    private var color: Color {
        if let tint { return tint }
        return v >= 90 ? NyxColor.crit : v >= 75 ? NyxColor.warn : NyxColor.ok
    }

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.07))
                Capsule()
                    .fill(color)
                    .frame(width: max(height, geo.size.width * v / 100))
            }
        }
        .frame(height: height)
        .accessibilityValue(Fmt.pct(value))
    }
}

/// A value in a ring, for the four figures of a host.
struct RingGauge: View {
    var label: String
    var value: Double?
    var unit: String = "%"
    var warn: Double = 75
    var crit: Double = 90
    var size: CGFloat = 92

    private var level: NyxLevel {
        guard let value else { return .off }
        if unit == "°C" { return value >= 90 ? .crit : value >= 80 ? .warn : .ok }
        return value >= crit ? .crit : value >= warn ? .warn : .ok
    }

    private var fraction: Double {
        guard let value else { return 0 }
        return unit == "°C" ? min(max(value / 100, 0), 1) : min(max(value / 100, 0), 1)
    }

    var body: some View {
        VStack(spacing: 8) {
            ZStack {
                Circle()
                    .stroke(Color.white.opacity(0.06), lineWidth: 8)
                Circle()
                    .trim(from: 0, to: fraction)
                    .stroke(level.color, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                    .rotationEffect(.degrees(-90))
                VStack(spacing: 0) {
                    Text(value.map { Fmt.number($0, digits: unit == "°C" ? 0 : 0) } ?? "—")
                        .scaledFont(size: 21, weight: .semibold, design: .rounded)
                        .monospacedDigit()
                        .foregroundStyle(NyxColor.fg)
                    Text(unit)
                        .scaledFont(size: 9, weight: .medium)
                        .foregroundStyle(NyxColor.fg3)
                }
            }
            .frame(width: size, height: size)
            Text(label)
                .scaledFont(size: 11.5, weight: .medium)
                .foregroundStyle(NyxColor.fg3)
        }
        .accessibilityElement(children: .combine)
    }
}

// MARK: - Controls

struct Choice<Value: Hashable>: Identifiable {
    var id: Value
    var label: String
    var icon: String?
}

/// A segmented control with a highlight that slides.
struct Segmented<Value: Hashable>: View {
    var choices: [Choice<Value>]
    @Binding var selection: Value
    var compact: Bool = false
    @Namespace private var highlight

    var body: some View {
        HStack(spacing: 2) {
            ForEach(choices) { choice in
                let selected = choice.id == selection
                Button {
                    withAnimation(.snappy(duration: 0.26, extraBounce: 0.08)) { selection = choice.id }
                } label: {
                    HStack(spacing: 5) {
                        if let icon = choice.icon {
                            Image(systemName: icon).scaledFont(size: compact ? 10 : 11, weight: .semibold)
                        }
                        Text(choice.label)
                            .scaledFont(size: compact ? 11 : 12, weight: .semibold)
                            .lineLimit(1)
                    }
                    .foregroundStyle(selected ? NyxColor.accentInk : NyxColor.fg2)
                    .padding(.horizontal, compact ? 9 : 12)
                    .padding(.vertical, compact ? 6 : 8)
                    .frame(maxWidth: .infinity, minHeight: compact ? 30 : 36)
                    .background {
                        if selected {
                            Capsule()
                                .fill(NyxColor.accent)
                                .matchedGeometryEffect(id: "seg", in: highlight)
                        }
                    }
                    .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
            }
        }
        .padding(3)
        .background(NyxColor.surface, in: Capsule())
        .overlay(Capsule().strokeBorder(NyxColor.line, lineWidth: 1))
    }
}

/// A small capsule label.
struct TagPill: View {
    var text: String
    var tint: Color = NyxColor.fg3

    var body: some View {
        Text(text)
            .scaledFont(size: 10.5, weight: .medium)
            .foregroundStyle(tint)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(tint.opacity(0.12), in: Capsule())
    }
}

struct IconBadge: View {
    var systemName: String
    var tint: Color = NyxColor.accent
    var size: CGFloat = 34

    var body: some View {
        Image(systemName: systemName)
            .scaledFont(size: size * 0.42, weight: .semibold)
            .foregroundStyle(tint)
            .frame(width: size, height: size)
            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: size * 0.32, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: size * 0.32, style: .continuous)
                    .strokeBorder(tint.opacity(0.18), lineWidth: 1)
            )
    }
}

struct SectionLabel: View {
    var text: String

    var body: some View {
        Text(text)
            .scaledFont(size: 12, weight: .medium)
            .foregroundStyle(NyxColor.fg3)
    }
}

struct EmptyNote: View {
    var icon: String = "sparkles"
    var text: String

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .scaledFont(size: 13)
                .foregroundStyle(NyxColor.fg3)
            Text(text)
                .scaledFont(size: 13)
                .foregroundStyle(NyxColor.fg3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 8)
    }
}

struct ErrorNote: View {
    var text: String

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .scaledFont(size: 12)
            Text(text).scaledFont(size: 12.5)
        }
        .foregroundStyle(NyxColor.crit)
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(NyxColor.crit.opacity(0.10), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

// MARK: - Rows

struct InfoRow: View {
    var label: String
    var value: String
    var mono: Bool = true

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label)
                .scaledFont(size: 12)
                .foregroundStyle(NyxColor.fg3)
            Spacer(minLength: 8)
            Text(value.isEmpty ? "—" : value)
                .scaledFont(size: 12.5, weight: .medium, design: mono ? .monospaced : .default)
                .foregroundStyle(NyxColor.fg2)
                .multilineTextAlignment(.trailing)
        }
    }
}

/// The icon of a host kind, with its tint.
enum HostGlyph {
    static func icon(_ kind: String) -> String {
        switch kind {
        case "proxmox": return "square.stack.3d.up.fill"
        case "physical": return "server.rack"
        case "vm": return "desktopcomputer"
        case "vps": return "cloud.fill"
        case "lxc", "ct": return "shippingbox.fill"
        case "oci": return "shippingbox.and.arrow.backward.fill"
        case "internet": return "globe"
        case "probe": return "dot.radiowaves.left.and.right"
        default: return "cpu"
        }
    }

    static func label(_ kind: String) -> String {
        switch kind {
        case "proxmox": return String(localized: "Proxmox")
        case "physical": return String(localized: "Physique")
        case "vm": return String(localized: "VM")
        case "vps": return String(localized: "VPS")
        case "lxc", "ct": return String(localized: "LXC")
        case "oci": return String(localized: "OCI")
        case "internet": return String(localized: "Internet")
        case "probe": return String(localized: "Sonde")
        default: return kind.uppercased()
        }
    }

    static func tint(_ kind: String) -> Color {
        switch kind {
        case "proxmox": return Color(hex: 0xE38B4F)
        case "physical": return Color(hex: 0x87D7F7)
        case "vm": return Color(hex: 0xC3BAFE)
        case "vps": return Color(hex: 0x91E3AE)
        case "lxc", "ct": return Color(hex: 0xF2CF6D)
        case "oci": return Color(hex: 0xFFB0CF)
        case "probe": return Color(hex: 0x87D7F7)
        default: return NyxColor.fg3
        }
    }
}
