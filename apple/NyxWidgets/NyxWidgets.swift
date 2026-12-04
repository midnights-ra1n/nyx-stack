import AppIntents
import SwiftUI
import WidgetKit

// MARK: - Palette

private extension Color {
    init(hex: UInt32) {
        self.init(
            .sRGB,
            red: Double((hex >> 16) & 0xFF) / 255,
            green: Double((hex >> 8) & 0xFF) / 255,
            blue: Double(hex & 0xFF) / 255
        )
    }
}

private enum Palette {
    static let bg = Color(hex: 0x0B0F15)
    static let surface = Color(hex: 0x1B232D)
    static let fg = Color(hex: 0xEDF1F6)
    static let fg2 = Color(hex: 0xBCC6D2)
    static let fg3 = Color(hex: 0x9AA6B5)
    static let accent = Color(hex: 0xE38B4F)
    static let ok = Color(hex: 0x91E3AE)
    static let warn = Color(hex: 0xF2CF6D)
    static let crit = Color(hex: 0xFB909E)

    static func level(_ raw: String) -> Color {
        switch raw {
        case "crit": return crit
        case "warn": return warn
        case "ok": return ok
        default: return fg3
        }
    }
}

// MARK: - Configuration

enum WidgetAspect: String, AppEnum {
    case overview, hosts, alerts

    static var typeDisplayRepresentation = TypeDisplayRepresentation(name: "Aspect")
    static var caseDisplayRepresentations: [WidgetAspect: DisplayRepresentation] = [
        .overview: DisplayRepresentation(title: "Aperçu", subtitle: "Hôtes, alertes et charge"),
        .hosts: DisplayRepresentation(title: "Hôtes", subtitle: "Les hôtes les plus chargés"),
        .alerts: DisplayRepresentation(title: "Alertes", subtitle: "Les alertes ouvertes"),
    ]
}

struct NyxWidgetIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Nyx"
    static var description = IntentDescription("L'état du homelab, sans ouvrir l'application.")

    @Parameter(title: "Aspect", default: .overview)
    var aspect: WidgetAspect
}

// MARK: - Timeline

struct NyxEntry: TimelineEntry {
    var date: Date
    var snapshot: WidgetSnapshot?
    var aspect: WidgetAspect
}

struct NyxProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> NyxEntry {
        NyxEntry(date: Date(), snapshot: .placeholder, aspect: .overview)
    }

    func snapshot(for configuration: NyxWidgetIntent, in context: Context) async -> NyxEntry {
        NyxEntry(date: Date(), snapshot: WidgetSnapshot.load() ?? .placeholder, aspect: configuration.aspect)
    }

    func timeline(for configuration: NyxWidgetIntent, in context: Context) async -> Timeline<NyxEntry> {
        let entry = NyxEntry(date: Date(), snapshot: WidgetSnapshot.load(), aspect: configuration.aspect)
        return Timeline(entries: [entry], policy: .after(Date().addingTimeInterval(15 * 60)))
    }
}

// MARK: - Widget

struct NyxWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "NyxWidget", intent: NyxWidgetIntent.self, provider: NyxProvider()) { entry in
            NyxWidgetView(entry: entry)
        }
        .configurationDisplayName("Nyx")
        .description("Les hôtes, les alertes et la charge de ton homelab, mis à jour par l'application.")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}

@main
struct NyxWidgetBundle: WidgetBundle {
    var body: some Widget {
        NyxWidget()
    }
}

// MARK: - Views

private struct Mark: View {
    var size: CGFloat = 24

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.29, style: .continuous)
                .fill(LinearGradient(colors: [Palette.accent, Color(hex: 0xC9753E)], startPoint: .topLeading, endPoint: .bottomTrailing))
            Image(systemName: "waveform.path.ecg")
                .font(.system(size: size * 0.50, weight: .bold))
                .foregroundStyle(Color(hex: 0x10161D))
        }
        .frame(width: size, height: size)
    }
}

private struct Header: View {
    var updated: Date?

    var body: some View {
        HStack(spacing: 7) {
            Mark(size: 21)
                .widgetAccentable()
            Text("NYX")
                .font(.system(size: 10, weight: .bold))
                .tracking(1.3)
                .foregroundStyle(Palette.fg)
            Spacer(minLength: 4)
            if let updated {
                Text(updated, style: .relative)
                    .font(.system(size: 9))
                    .foregroundStyle(Palette.fg3)
                    .privacySensitive()
            }
        }
    }
}

private struct Bar: View {
    var value: Double
    var color: Color = Palette.accent
    var height: CGFloat = 5

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(Color.white.opacity(0.09))
                Capsule()
                    .fill(color)
                    .frame(width: max(height, geo.size.width * min(max(value, 0), 100) / 100))
            }
        }
        .frame(height: height)
    }
}

private struct Figure: View {
    var label: String
    var value: String
    var color: Color = Palette.fg

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(value)
                .font(.system(size: 21, weight: .semibold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.65)
            Text(label.uppercased())
                .font(.system(size: 8, weight: .semibold))
                .tracking(0.6)
                .foregroundStyle(Palette.fg3)
                .lineLimit(1)
        }
    }
}

private struct EmptyWidget: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Mark(size: 28)
                .widgetAccentable()
            Text("Ouvre Nyx")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Palette.fg)
            Text("Les chiffres apparaissent après le premier rafraîchissement.")
                .font(.system(size: 10))
                .foregroundStyle(Palette.fg3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
        .padding(2)
    }
}

struct NyxWidgetView: View {
    var entry: NyxEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if let snapshot = entry.snapshot {
                switch family {
                case .systemSmall: small(snapshot)
                case .systemLarge: large(snapshot)
                default: medium(snapshot)
                }
            } else {
                EmptyWidget()
            }
        }
        .containerBackground(for: .widget) {
            ZStack {
                LinearGradient(colors: [Palette.bg, Color(hex: 0x151C26)], startPoint: .top, endPoint: .bottom)
                RadialGradient(colors: [Palette.accent.opacity(0.10), .clear], center: .topTrailing, startRadius: 0, endRadius: 220)
            }
        }
    }

    // MARK: Small

    private func small(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Mark(size: 20)
                    .widgetAccentable()
                Spacer()
                if s.alerts > 0 {
                    Image(systemName: "bell.badge.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(s.alertsCrit > 0 ? Palette.crit : Palette.warn)
                }
            }
            Spacer(minLength: 8)
            Text("\(s.hostsOnline)/\(s.hostsTotal)")
                .font(.system(size: 30, weight: .bold, design: .rounded))
                .monospacedDigit()
                .foregroundStyle(Palette.fg)
                .minimumScaleFactor(0.7)
                .lineLimit(1)
            Text("HÔTES EN LIGNE")
                .font(.system(size: 8.5, weight: .semibold))
                .tracking(0.7)
                .foregroundStyle(Palette.fg3)
            HStack(spacing: 8) {
                Text("\(Int(s.cpu.rounded()))% CPU")
                Text("\(s.alerts) alerte\(s.alerts > 1 ? "s" : "")")
                    .foregroundStyle(s.alertsCrit > 0 ? Palette.crit : s.alerts > 0 ? Palette.warn : Palette.ok)
            }
            .font(.system(size: 9, weight: .medium))
            .foregroundStyle(Palette.fg2)
            .lineLimit(1)
            .minimumScaleFactor(0.75)
            .padding(.top, 4)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    // MARK: Medium

    private func medium(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Header(updated: s.updated)
            HStack(spacing: 0) {
                Figure(label: "Hôtes", value: "\(s.hostsOnline)/\(s.hostsTotal)")
                divider
                Figure(label: "Alertes", value: "\(s.alerts)", color: s.alertsCrit > 0 ? Palette.crit : s.alerts > 0 ? Palette.warn : Palette.ok)
                divider
                Figure(label: "Conteneurs", value: "\(s.containersRunning)/\(s.containersTotal)")
                divider
                Figure(label: "Sondes HS", value: "\(s.probesDown)", color: s.probesDown > 0 ? Palette.crit : Palette.ok)
            }
            HStack(spacing: 10) {
                load("CPU", s.cpu, Palette.accent)
                load("RAM", s.mem, Color(hex: 0x87D7F7))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private var divider: some View {
        Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 30).padding(.horizontal, 9)
    }

    private func load(_ label: String, _ value: Double, _ color: Color) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack {
                Text(label)
                    .font(.system(size: 9, weight: .semibold))
                    .foregroundStyle(Palette.fg3)
                Spacer()
                Text("\(Int(value.rounded())) %")
                    .font(.system(size: 9, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Palette.fg2)
            }
            Bar(value: value, color: color)
        }
    }

    // MARK: Large

    private func large(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Header(updated: s.updated)
            HStack(spacing: 0) {
                Figure(label: "Hôtes en ligne", value: "\(s.hostsOnline)/\(s.hostsTotal)")
                divider
                Figure(label: "Alertes", value: "\(s.alerts)", color: s.alertsCrit > 0 ? Palette.crit : s.alerts > 0 ? Palette.warn : Palette.ok)
                divider
                Figure(label: "Conteneurs", value: "\(s.containersRunning)/\(s.containersTotal)")
                divider
                Figure(label: "CPU", value: "\(Int(s.cpu.rounded())) %")
                divider
                Figure(label: "RAM", value: "\(Int(s.mem.rounded())) %")
            }
            switch entry.aspect {
            case .alerts: alertList(s)
            case .hosts, .overview: hostList(s)
            }
            Spacer(minLength: 0)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func hostList(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(entry.aspect == .hosts ? "LES PLUS CHARGÉS" : "CHARGE DES HÔTES")
                .font(.system(size: 8.5, weight: .semibold))
                .tracking(0.7)
                .foregroundStyle(Palette.fg3)
            ForEach(s.hosts.prefix(entry.aspect == .hosts ? 5 : 4)) { host in
                HStack(spacing: 9) {
                    Circle()
                        .fill(Palette.level(host.level))
                        .frame(width: 6, height: 6)
                    Text(host.name)
                        .font(.system(size: 11, weight: .medium))
                        .foregroundStyle(Palette.fg)
                        .lineLimit(1)
                        .privacySensitive()
                    if host.guest {
                        Text("VM")
                            .font(.system(size: 7.5, weight: .bold))
                            .foregroundStyle(Palette.fg3)
                            .padding(.horizontal, 4)
                            .padding(.vertical, 1)
                            .background(Color.white.opacity(0.07), in: Capsule())
                    }
                    Spacer(minLength: 6)
                    Bar(value: host.cpu, color: host.cpu >= 90 ? Palette.crit : host.cpu >= 75 ? Palette.warn : Palette.accent, height: 4)
                        .frame(width: 78)
                    Text("\(Int(host.cpu.rounded())) %")
                        .font(.system(size: 9, weight: .medium, design: .monospaced))
                        .foregroundStyle(Palette.fg2)
                        .frame(width: 30, alignment: .trailing)
                }
            }
            if s.hosts.isEmpty {
                Text("Aucun hôte en ligne.")
                    .font(.system(size: 10))
                    .foregroundStyle(Palette.fg3)
            }
        }
        .padding(.top, 2)
    }

    private func alertList(_ s: WidgetSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            Text("ALERTES OUVERTES")
                .font(.system(size: 8.5, weight: .semibold))
                .tracking(0.7)
                .foregroundStyle(Palette.fg3)
            if s.alertLines.isEmpty {
                Text("Rien à signaler.")
                    .font(.system(size: 11))
                    .foregroundStyle(Palette.ok)
            } else {
                ForEach(s.alertLines) { alert in
                    HStack(spacing: 8) {
                        Circle().fill(Palette.level(alert.level)).frame(width: 6, height: 6)
                        Text(alert.message)
                            .font(.system(size: 11))
                            .foregroundStyle(Palette.fg2)
                            .lineLimit(1)
                        Spacer(minLength: 4)
                        Text(alert.host)
                            .font(.system(size: 9))
                            .foregroundStyle(Palette.fg3)
                            .lineLimit(1)
                    }
                    .privacySensitive()
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 2)
    }
}
