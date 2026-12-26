import SwiftUI

struct WatchView: View {
    var link: PhoneLink

    var body: some View {
        NavigationStack {
            List {
                if let s = link.snapshot {
                    figures(s)
                    alerts(s)
                    hosts(s)
                } else {
                    ContentUnavailableView("Rien à afficher", systemImage: "iphone",
                                           description: Text("Connectez le monitoring dans Nyx sur l'iPhone."))
                        .listRowBackground(Color.clear)
                }
            }
            .navigationTitle("Nyx")
            .refreshable { await link.refresh() }
        }
    }

    private func figures(_ s: WidgetSnapshot) -> some View {
        Section {
            figure("Hôtes en ligne", "\(s.hostsOnline)/\(s.hostsTotal)", s.hostsOnline < s.hostsTotal ? .warn : .ok)
            figure("Alertes", "\(s.alerts)", s.alertsCrit > 0 ? .crit : s.alerts > 0 ? .warn : .ok)
            if s.probesTotal > 0 {
                figure("Sondes HS", "\(s.probesDown)", s.probesDown > 0 ? .crit : .ok)
            }
            if s.containersTotal > 0 {
                figure("Conteneurs", "\(s.containersRunning)/\(s.containersTotal)", .ok)
            }
        } footer: {
            VStack(alignment: .leading) {
                Text("Relevé il y a \(Text(s.updated, style: .relative))")
                if link.unreachable {
                    Text("iPhone injoignable : derniers chiffres reçus.")
                        .foregroundStyle(NyxColor.warn)
                }
            }
        }
    }

    private func figure(_ label: LocalizedStringKey, _ value: String, _ level: NyxLevel) -> some View {
        LabeledContent(label) {
            Text(value)
                .font(.title3.weight(.semibold).monospacedDigit())
                .foregroundStyle(level == .ok ? NyxColor.fg : level.color)
        }
    }

    private func alerts(_ s: WidgetSnapshot) -> some View {
        Section("Alertes ouvertes") {
            if s.alertLines.isEmpty {
                Text("Rien à signaler.").foregroundStyle(NyxColor.fg2)
            }
            ForEach(s.alertLines) { alert in
                let level = NyxLevel(alert.level)
                HStack(alignment: .firstTextBaseline) {
                    Image(systemName: level == .crit ? "xmark.octagon.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(level.color)
                        .accessibilityLabel(level.label)
                    VStack(alignment: .leading) {
                        Text(alert.message)
                        Text(alert.host).font(.caption2).foregroundStyle(NyxColor.fg3)
                    }
                }
                .accessibilityElement(children: .combine)
                .privacySensitive()
            }
        }
    }

    @ViewBuilder
    private func hosts(_ s: WidgetSnapshot) -> some View {
        if !s.hosts.isEmpty {
            Section("Les plus chargés") {
                ForEach(s.hosts) { host in
                    VStack(alignment: .leading) {
                        Text(host.name).lineLimit(1)
                        Text("CPU \(Fmt.pct(host.cpu)) · RAM \(Fmt.pct(host.mem))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(NyxColor.fg2)
                    }
                    .privacySensitive()
                }
            }
        }
    }
}
