import SwiftUI

/// The palette of Nyx: slate surfaces with a hint of blue, the logo's orange as accent.
enum NyxColor {
    static let bgDeep = Color(hex: 0x0B0F15)
    static let bg = Color(hex: 0x141A22)
    static let bgSoft = Color(hex: 0x0E1319)
    static let surface = Color(hex: 0x1B232D)
    static let raised = Color(hex: 0x27313E)
    static let line = Color(hex: 0xC5D3E5).opacity(0.10)
    static let lineStrong = Color(hex: 0xC5D3E5).opacity(0.20)

    static let fg = Color(hex: 0xEDF1F6)
    static let fg2 = Color(hex: 0xBCC6D2)
    static let fg3 = Color(hex: 0x9AA6B5)

    static let accent = Color(hex: 0xE38B4F)
    static let accentSoft = Color(hex: 0xE38B4F).opacity(0.16)
    static let accentInk = Color(hex: 0x1B1209)

    static let ok = Color(hex: 0x91E3AE)
    static let warn = Color(hex: 0xF2CF6D)
    static let crit = Color(hex: 0xFB909E)
    static let info = Color(hex: 0x87D7F7)

    static let series: [Color] = [
        Color(hex: 0xE38B4F), Color(hex: 0x87D7F7), Color(hex: 0xC3BAFE), Color(hex: 0xFFB0CF),
        Color(hex: 0x91E3AE), Color(hex: 0xF2CF6D), Color(hex: 0x7FA7F5), Color(hex: 0xE0A98F),
    ]
}

extension Color {
    init(hex: UInt32, opacity: Double = 1) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255,
            opacity: opacity
        )
    }
}

/// The state of a host, a probe or an alert, shared by every screen.
enum NyxLevel: String, CaseIterable {
    case ok, warn, crit, info, off

    init(_ raw: String?) {
        self = NyxLevel(rawValue: (raw ?? "").lowercased()) ?? .off
    }

    var color: Color {
        switch self {
        case .ok: return NyxColor.ok
        case .warn: return NyxColor.warn
        case .crit: return NyxColor.crit
        case .info: return NyxColor.info
        case .off: return NyxColor.fg3
        }
    }

    var soft: Color { color.opacity(0.14) }

    var label: String {
        switch self {
        case .ok: return "En ligne"
        case .warn: return "Attention"
        case .crit: return "Critique"
        case .info: return "Info"
        case .off: return "Hors ligne"
        }
    }
}

/// A faint dot grid over the gradient: the "graph paper" of the sketch views.
struct NyxGrid: View {
    var spacing: CGFloat = 28
    var opacity: Double = 0.20

    var body: some View {
        Canvas { context, size in
            var path = Path()
            var x: CGFloat = 0
            while x <= size.width {
                var y: CGFloat = 0
                while y <= size.height {
                    path.addEllipse(in: CGRect(x: x, y: y, width: 1.1, height: 1.1))
                    y += spacing
                }
                x += spacing
            }
            context.fill(path, with: .color(.white.opacity(opacity)))
        }
        .allowsHitTesting(false)
    }
}

/// The app's backdrop: deep slate, two soft glows, and a hint of paper.
struct NyxBackdrop: View {
    var body: some View {
        ZStack {
            LinearGradient(
                colors: [NyxColor.bgDeep, NyxColor.bg, Color(hex: 0x101823)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [NyxColor.accent.opacity(0.16), .clear],
                center: UnitPoint(x: 0.92, y: -0.05),
                startRadius: 0,
                endRadius: 430
            )
            RadialGradient(
                colors: [NyxColor.info.opacity(0.09), .clear],
                center: UnitPoint(x: -0.1, y: 0.9),
                startRadius: 0,
                endRadius: 520
            )
            NyxGrid()
        }
        .ignoresSafeArea()
    }
}

// MARK: - Formatting, as the web interface writes numbers

enum Fmt {
    static func number(_ value: Double?, digits: Int = 1) -> String {
        guard let value else { return "—" }
        return value.formatted(.number.precision(.fractionLength(0...digits)))
    }

    static func pct(_ value: Double?) -> String {
        guard let value else { return "—" }
        return "\(number(value, digits: value < 10 ? 1 : 0)) %"
    }

    static func bytes(_ value: Double?) -> String {
        guard let value else { return "—" }
        let units = ["o", "Kio", "Mio", "Gio", "Tio", "Pio"]
        var v = max(0, value)
        var i = 0
        while v >= 1024 && i < units.count - 1 { v /= 1024; i += 1 }
        return "\(number(v, digits: v >= 100 || i == 0 ? 0 : 1)) \(units[i])"
    }

    static func bps(_ value: Double?) -> String {
        guard let value else { return "—" }
        let units = ["o", "Kio", "Mio", "Gio"]
        var v = max(0, value)
        var i = 0
        while v >= 1024 && i < units.count - 1 { v /= 1024; i += 1 }
        return "\(number(v, digits: v >= 100 || i == 0 ? 0 : 1)) \(units[i])/s"
    }

    static func temperature(_ value: Double?) -> String {
        guard let value else { return "—" }
        return "\(number(value, digits: 0)) °C"
    }

    static func uptime(_ seconds: Double?) -> String {
        guard let seconds, seconds > 0 else { return "—" }
        let total = Int(seconds)
        let d = total / 86_400, h = (total % 86_400) / 3_600, m = (total % 3_600) / 60
        if d > 0 { return "\(d) j \(h) h" }
        if h > 0 { return "\(h) h \(m) min" }
        return "\(m) min"
    }

    static func percentOfCapacity(_ used: Double, _ total: Double) -> Double {
        total > 0 ? used / total * 100 : 0
    }

    private static let pbDate: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd HH:mm:ss.SSSZ"
        return f
    }()

    static func date(_ raw: String?) -> Date? {
        guard let raw, !raw.isEmpty else { return nil }
        if let d = pbDate.date(from: raw.replacingOccurrences(of: ".000Z", with: ".000+0000")) { return d }
        return ISO8601DateFormatter().date(from: raw)
    }

    static func ago(_ raw: String?) -> String {
        guard let date = date(raw) else { return "—" }
        return ago(seconds: Date().timeIntervalSince(date))
    }

    static func ago(seconds: Double) -> String {
        let s = max(0, seconds)
        if s < 60 { return "à l'instant" }
        if s < 3_600 { return "il y a \(Int(s / 60)) min" }
        if s < 86_400 { return "il y a \(Int(s / 3_600)) h" }
        return "il y a \(Int(s / 86_400)) j"
    }

    static func day(_ raw: String?) -> String {
        guard let date = date(raw) else { return "—" }
        return date.formatted(.dateTime.day().month(.abbreviated))
    }

    static func clock(_ date: Date?) -> String {
        guard let date else { return "—" }
        return date.formatted(date: .omitted, time: .shortened)
    }
}
