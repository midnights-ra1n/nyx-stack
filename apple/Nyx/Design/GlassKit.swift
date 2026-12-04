import SwiftUI

// MARK: - Mark

/// The Nyx logo: an orange tile with the monitoring waveform cut out of it.
struct NyxMark: View {
    var size: CGFloat = 64
    var showsGlow: Bool = true

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.29, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [NyxColor.accent, Color(hex: 0xC9753E)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                )
            RoundedRectangle(cornerRadius: size * 0.29, style: .continuous)
                .fill(
                    LinearGradient(
                        colors: [.white.opacity(0.26), .clear, .black.opacity(0.16)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
            Waveform()
                .stroke(style: StrokeStyle(lineWidth: size * 5 / 64, lineCap: .round, lineJoin: .round))
                .foregroundStyle(.black)
                .blendMode(.destinationOut)
            Circle()
                .fill(.black)
                .frame(width: size * 7 / 64, height: size * 7 / 64)
                .offset(x: size * 23 / 64, y: 0)
                .blendMode(.destinationOut)
        }
        .compositingGroup()
        .frame(width: size, height: size)
        .shadow(color: showsGlow ? NyxColor.accent.opacity(0.35) : .clear, radius: size * 0.26, y: size * 0.08)
        .accessibilityLabel("Nyx")
    }
}

private struct Waveform: Shape {
    func path(in rect: CGRect) -> Path {
        let s = rect.width / 64
        var p = Path()
        p.move(to: CGPoint(x: 10 * s, y: 36 * s))
        p.addLine(to: CGPoint(x: 21 * s, y: 36 * s))
        p.addLine(to: CGPoint(x: 27 * s, y: 19 * s))
        p.addLine(to: CGPoint(x: 35 * s, y: 47 * s))
        p.addLine(to: CGPoint(x: 40 * s, y: 32 * s))
        p.addLine(to: CGPoint(x: 46 * s, y: 32 * s))
        return p
    }
}

// MARK: - Glass card

/// A panel of Liquid Glass, the base block of every screen.
struct GlassPanel<Content: View>: View {
    var title: String?
    var icon: String?
    var tint: Color = NyxColor.accent
    var padding: CGFloat = 18
    var radius: CGFloat = 26
    var trailing: AnyView?
    @ViewBuilder var content: () -> Content

    init(
        title: String? = nil,
        icon: String? = nil,
        tint: Color = NyxColor.accent,
        padding: CGFloat = 18,
        radius: CGFloat = 26,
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
        VStack(alignment: .leading, spacing: 14) {
            if title != nil || trailing != nil {
                HStack(spacing: 10) {
                    if let icon {
                        Image(systemName: icon)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(tint)
                            .frame(width: 26, height: 26)
                            .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    if let title {
                        Text(title)
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(NyxColor.fg)
                    }
                    Spacer(minLength: 8)
                    trailing
                }
            }
            content()
        }
        .padding(padding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular.tint(tint.opacity(0.035)), in: .rect(cornerRadius: radius))
        .overlay {
            RoundedRectangle(cornerRadius: radius, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [.white.opacity(0.14), .white.opacity(0.02), .white.opacity(0.05)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 1
                )
                .allowsHitTesting(false)
        }
    }
}

// MARK: - Status

struct StatusDot: View {
    var level: NyxLevel
    var size: CGFloat = 8
    var pulsing: Bool = false

    var body: some View {
        Circle()
            .fill(level.color)
            .frame(width: size, height: size)
            .shadow(color: level.color.opacity(0.8), radius: pulsing ? 6 : 3)
            .overlay {
                if pulsing && level != .off {
                    Circle()
                        .stroke(level.color.opacity(0.5), lineWidth: 1)
                        .scaleEffect(1.9)
                        .opacity(0.7)
                }
            }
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
                .font(.system(size: 11, weight: .semibold))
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
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(tint)
                    .frame(width: 26, height: 26)
                    .background(tint.opacity(0.14), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                Spacer()
                StatusDot(level: level, size: 6)
            }
            Text(value)
                .font(.system(size: 27, weight: .semibold, design: .rounded))
                .foregroundStyle(NyxColor.fg)
                .monospacedDigit()
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            VStack(alignment: .leading, spacing: 2) {
                Text(label.uppercased())
                    .font(.system(size: 9.5, weight: .semibold))
                    .tracking(0.8)
                    .foregroundStyle(NyxColor.fg3)
                if let sub {
                    Text(sub)
                        .font(.system(size: 11))
                        .foregroundStyle(level == .ok ? NyxColor.fg3 : level.color)
                        .lineLimit(1)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .glassEffect(.regular, in: .rect(cornerRadius: 22))
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(.white.opacity(0.07), lineWidth: 1)
                .allowsHitTesting(false)
        }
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
                    .fill(LinearGradient(colors: [color.opacity(0.65), color], startPoint: .leading, endPoint: .trailing))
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
                    .stroke(
                        AngularGradient(colors: [level.color.opacity(0.55), level.color], center: .center),
                        style: StrokeStyle(lineWidth: 8, lineCap: .round)
                    )
                    .rotationEffect(.degrees(-90))
                    .shadow(color: level.color.opacity(0.35), radius: 6)
                VStack(spacing: 0) {
                    Text(value.map { Fmt.number($0, digits: unit == "°C" ? 0 : 0) } ?? "—")
                        .font(.system(size: 21, weight: .semibold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(NyxColor.fg)
                    Text(unit)
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(NyxColor.fg3)
                }
            }
            .frame(width: size, height: size)
            Text(label.uppercased())
                .font(.system(size: 9.5, weight: .semibold))
                .tracking(0.7)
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

/// A segmented control carved from glass, with a highlight that slides.
struct GlassSegmented<Value: Hashable>: View {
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
                            Image(systemName: icon).font(.system(size: compact ? 10 : 11, weight: .semibold))
                        }
                        Text(choice.label)
                            .font(.system(size: compact ? 11 : 12, weight: .semibold))
                            .lineLimit(1)
                    }
                    .foregroundStyle(selected ? NyxColor.accentInk : NyxColor.fg2)
                    .padding(.horizontal, compact ? 9 : 12)
                    .padding(.vertical, compact ? 6 : 7)
                    .frame(maxWidth: .infinity)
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
                .accessibilityAddTraits(selected ? [.isSelected] : [])
            }
        }
        .padding(3)
        .glassEffect(.regular, in: .capsule)
    }
}

/// A small capsule label.
struct TagPill: View {
    var text: String
    var tint: Color = NyxColor.fg3

    var body: some View {
        Text(text)
            .font(.system(size: 10.5, weight: .medium))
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
            .font(.system(size: size * 0.42, weight: .semibold))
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
        Text(text.uppercased())
            .font(.system(size: 10, weight: .semibold))
            .tracking(1)
            .foregroundStyle(NyxColor.fg3)
    }
}

struct EmptyNote: View {
    var icon: String = "sparkles"
    var text: String

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: icon)
                .font(.system(size: 13))
                .foregroundStyle(NyxColor.fg3)
            Text(text)
                .font(.system(size: 13))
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
                .font(.system(size: 12))
            Text(text).font(.system(size: 12.5))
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
                .font(.system(size: 12))
                .foregroundStyle(NyxColor.fg3)
            Spacer(minLength: 8)
            Text(value.isEmpty ? "—" : value)
                .font(.system(size: 12.5, weight: .medium, design: mono ? .monospaced : .default))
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
        case "proxmox": return "Proxmox"
        case "physical": return "Physique"
        case "vm": return "VM"
        case "vps": return "VPS"
        case "lxc", "ct": return "LXC"
        case "oci": return "OCI"
        case "internet": return "Internet"
        case "probe": return "Sonde"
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
