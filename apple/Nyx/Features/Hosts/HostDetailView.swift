import SwiftUI
#if os(iOS)
import UIKit
#endif

enum DetailSection: String, CaseIterable, Identifiable {
    case overview, storage, containers, services, updates

    var id: String { rawValue }

    var label: String {
        switch self {
        case .overview: return String(localized: "Vue")
        case .storage: return String(localized: "Disques")
        case .containers: return String(localized: "Conteneurs")
        case .services: return String(localized: "Services")
        case .updates: return String(localized: "MAJ")
        }
    }
}

struct HostDetailView: View {
    let hostID: String
    @Environment(NyxStore.self) private var store
    @State private var section: DetailSection = .overview
    @State private var copied = false

    private var host: Host? { store.hosts.first { $0.id == hostID } }

    var body: some View {
        ScrollView {
            VStack(spacing: 14) {
                if let host {
                    header(host)
                    sectionPicker
                    switch section {
                    case .overview: overview(host)
                    case .storage: storage(host)
                    case .containers: containers(host)
                    case .services: services(host)
                    case .updates: updates(host)
                    }
                } else {
                    ProgressView().tint(NyxColor.accent).padding(.top, 80)
                }
            }
            .padding(.horizontal, 16)
            .padding(.top, 6)
            .padding(.bottom, NyxMetrics.bottomInset)
        }
        .scrollIndicators(.hidden)
        .background(NyxBackdrop())
        .navigationTitle(host?.name ?? String(localized: "Hôte"))
        .nyxTitle(inline: true)
        .refreshable { await store.fetchHost(hostID) }
        .task {
            await store.fetchHost(hostID)
            await store.loadHostSeries(hostID)
        }
        .toolbar {
            if let host {
                ToolbarItem(placement: .nyxTrailing) {
                    Menu {
                        Button {
                            Task { await store.fetchHost(hostID) }
                        } label: {
                            Label("Actualiser", systemImage: "arrow.clockwise")
                        }
                        if !host.agentVersion.isEmpty {
                            Button {
                                Task { await store.checkUpdates(host) }
                            } label: {
                                Label("Vérifier les mises à jour", systemImage: "magnifyingglass")
                            }
                            Button {
                                Task { await store.updateHost(host) }
                            } label: {
                                Label("Mettre à jour", systemImage: "arrow.down.circle")
                            }
                            Menu("Type d'hôte") {
                                ForEach([("vm", "VM"), ("physical", "Serveur physique"), ("proxmox", "Proxmox"), ("vps", "VPS")], id: \.0) { kind, label in
                                    Button(label) {
                                        Task {
                                            _ = try? await store.api?.send("/api/hosts/\(hostID)/command", method: "POST", json: ["action": "set_kind", "kind": kind, "ct_autoinstall": false])
                                            await store.fetchHost(hostID)
                                        }
                                    }
                                }
                            }
                        }
                        Button {
                            NyxPlatform.copy(host.ip)
                            copied = true
                        } label: {
                            Label(copied ? String(localized: "Adresse copiée") : String(localized: "Copier l'adresse"), systemImage: "doc.on.doc")
                        }
                        if !host.ip.isEmpty {
                            Button {
                                if let url = URL(string: "http://\(host.ip)") {
                                    NyxPlatform.open(url)
                                }
                            } label: {
                                Label("Ouvrir dans le navigateur", systemImage: "safari")
                            }
                        }
                        Divider()
                        Button {
                            Task { await store.setMuted(host, muted: !host.muted) }
                        } label: {
                            Label(host.muted ? String(localized: "Réactiver les alertes") : String(localized: "Mettre les alertes en pause"),
                                  systemImage: host.muted ? "bell.fill" : "bell.slash.fill")
                        }
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .scaledFont(size: 15, weight: .semibold)
                    }
                }
            }
        }
    }

    // MARK: Header

    private func header(_ host: Host) -> some View {
        Card(padding: NyxMetrics.heroPadding) {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .top, spacing: 13) {
                    IconBadge(systemName: HostGlyph.icon(host.displayKind), tint: HostGlyph.tint(host.displayKind), size: 48)
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 7) {
                            Text(host.name)
                                .scaledFont(size: 22, weight: .semibold, design: .rounded)
                                .foregroundStyle(NyxColor.fg)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                            if host.muted {
                                Image(systemName: "bell.slash.fill")
                                    .scaledFont(size: 10)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                        }
                        Text(host.ip.isEmpty ? HostGlyph.label(host.displayKind) : host.ip)
                            .scaledFont(size: 11.5, design: .monospaced)
                            .foregroundStyle(NyxColor.fg3)
                        HStack(spacing: 5) {
                            TagPill(text: HostGlyph.label(host.displayKind), tint: HostGlyph.tint(host.displayKind))
                            if host.vmid > 0 {
                                TagPill(text: "\(host.displayKind == "ct" ? "CT" : "VM") \(host.vmid)", tint: NyxColor.fg3)
                            }
                            if host.agentOutdated {
                                TagPill(text: String(localized: "agent à jour ?"), tint: NyxColor.warn)
                            }
                        }
                    }
                    Spacer(minLength: 0)
                    StatusPill(level: host.level)
                }

                if !host.tagList.isEmpty {
                    ScrollView(.horizontal) {
                        HStack(spacing: 6) {
                            ForEach(host.tagList, id: \.self) { tag in
                                TagPill(text: tag, tint: NyxColor.accent)
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .padding(.top, -6)
                }

                if let issues = host.issues, !issues.isEmpty {
                    VStack(spacing: 6) {
                        ForEach(issues, id: \.message) { issue in
                            HStack(alignment: .top, spacing: 8) {
                                StatusDot(level: NyxLevel(issue.level), size: 6).padding(.top, 5)
                                Text(issue.message)
                                    .scaledFont(size: 11.5)
                                    .foregroundStyle(NyxColor.fg2)
                                    .fixedSize(horizontal: false, vertical: true)
                                Spacer(minLength: 0)
                            }
                            .padding(9)
                            .background(NyxLevel(issue.level).soft, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        }
                    }
                }

                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 4), count: 4), spacing: 8) {
                    RingGauge(label: String(localized: "CPU"), value: host.cpu, size: 70)
                    RingGauge(label: String(localized: "Mémoire"), value: host.mem, size: 70)
                    RingGauge(label: String(localized: "Disque"), value: host.disk, size: 70)
                    RingGauge(label: String(localized: "Temp."), value: host.temp, unit: String(localized: "°C"), size: 70)
                }

                HStack(spacing: 0) {
                    footCell(icon: "clock.arrow.circlepath", value: Fmt.uptime(host.uptimeS), label: String(localized: "uptime"))
                    Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 26)
                    footCell(icon: "arrow.down.circle", value: Fmt.bps(host.rx), label: String(localized: "entrant"))
                    Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 26)
                    footCell(icon: "arrow.up.circle", value: Fmt.bps(host.tx), label: String(localized: "sortant"))
                }
            }
        }
    }

    private func footCell(icon: String, value: String, label: String) -> some View {
        VStack(spacing: 2) {
            HStack(spacing: 4) {
                Image(systemName: icon)
                    .scaledFont(size: 9)
                    .foregroundStyle(NyxColor.fg3)
                Text(value)
                    .scaledFont(size: 11.5, weight: .medium, design: .rounded)
                    .foregroundStyle(NyxColor.fg)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            Text(label)
                .scaledFont(size: 9)
                .foregroundStyle(NyxColor.fg3)
        }
        .frame(maxWidth: .infinity)
    }

    private var sectionPicker: some View {
        Segmented(
            choices: DetailSection.allCases.map { Choice(id: $0, label: $0.label) },
            selection: $section,
            compact: true
        )
    }

    // MARK: Overview

    private func overview(_ host: Host) -> some View {
        VStack(spacing: 14) {
            Card(
                title: String(localized: "Historique"),
                icon: "chart.xyaxis.line",
                trailing: AnyView(
                    Menu {
                        ForEach(RangeChoice.allCases, id: \.self) { range in
                            Button(range.label) { store.setRange(range) }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(store.selectedRange.label)
                                .scaledFont(size: 11, weight: .semibold)
                            Image(systemName: "chevron.down")
                                .scaledFont(size: 8, weight: .bold)
                        }
                        .foregroundStyle(NyxColor.fg2)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                    }
                    .buttonStyle(.nyxSecondary)
                    .controlSize(.mini)
                )
            ) {
                if let points = store.hostSeries[host.id], !points.isEmpty {
                    LoadChart(points: points, height: 180)
                    HStack(spacing: 16) {
                        HStack(spacing: 6) {
                            Circle().fill(NyxColor.accent).frame(width: 7, height: 7)
                            Text("CPU").scaledFont(size: 11).foregroundStyle(NyxColor.fg2)
                        }
                        HStack(spacing: 6) {
                            Circle().fill(NyxColor.info).frame(width: 7, height: 7)
                            Text("Mémoire").scaledFont(size: 11).foregroundStyle(NyxColor.fg2)
                        }
                        Spacer()
                    }
                } else {
                    EmptyNote(icon: "chart.bar", text: String(localized: "Historique en cours de chargement."))
                        .frame(height: 160)
                }
            }

            Card(title: String(localized: "Système"), icon: "cpu", tint: NyxColor.info) {
                VStack(spacing: 9) {
                    InfoRow(label: String(localized: "Système"), value: host.os, mono: false)
                    InfoRow(label: String(localized: "Noyau"), value: host.kernel)
                    InfoRow(label: String(localized: "Architecture"), value: host.arch)
                    InfoRow(label: String(localized: "Nom d'hôte"), value: host.hostname)
                    InfoRow(label: String(localized: "Agent"), value: host.agentVersion.isEmpty ? "absent" : host.agentVersion)
                    InfoRow(label: String(localized: "Dernière remontée"), value: lastSeen(host))
                    if !host.parent.isEmpty {
                        InfoRow(label: String(localized: "Parent"), value: store.hosts.first { $0.id == host.parent }?.name ?? host.parent)
                    }
                    if !host.pveNode.isEmpty {
                        InfoRow(label: String(localized: "Nœud Proxmox"), value: host.pveNode)
                    }
                    if host.rebootRequired {
                        HStack {
                            Text("Redémarrage requis")
                                .scaledFont(size: 12)
                                .foregroundStyle(NyxColor.fg3)
                            Spacer()
                            TagPill(text: String(localized: "à planifier"), tint: NyxColor.warn)
                        }
                    }
                }
            }

            servicesSummary(host)
            updatesSummary(host)
        }
    }

    private func lastSeen(_ host: Host) -> String {
        guard host.lastSeen > 0 else { return "jamais" }
        return Fmt.ago(seconds: Date().timeIntervalSince1970 - Double(host.lastSeen))
    }

    private func servicesSummary(_ host: Host) -> some View {
        Card(title: String(localized: "Services"), icon: "gearshape.2.fill", tint: NyxColor.ok) {
            if host.servicesTotal == 0 {
                EmptyNote(text: String(localized: "Aucun service rapporté."))
            } else {
                HStack(spacing: 0) {
                    summaryFigure("\(host.servicesRunning)", "actifs", NyxColor.ok)
                    Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 30)
                    summaryFigure("\(host.servicesFailed)", String(localized: "en échec"), host.servicesFailed > 0 ? NyxColor.crit : NyxColor.fg3)
                    Rectangle().fill(Color.white.opacity(0.07)).frame(width: 1, height: 30)
                    summaryFigure("\(host.servicesTotal)", String(localized: "au total"), NyxColor.fg2)
                }
            }
        }
    }

    private func updatesSummary(_ host: Host) -> some View {
        Card(title: String(localized: "Mises à jour"), icon: "arrow.down.circle.fill", tint: NyxColor.info) {
            if host.updates == 0 {
                EmptyNote(icon: "checkmark.seal.fill", text: String(localized: "Système à jour."))
            } else {
                HStack {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("\(host.updates) paquet\(host.updates > 1 ? "s" : "") en attente")
                            .scaledFont(size: 13, weight: .medium)
                            .foregroundStyle(NyxColor.fg)
                        if host.security > 0 {
                            Text("dont \(host.security) de sécurité")
                                .scaledFont(size: 11)
                                .foregroundStyle(NyxColor.crit)
                        }
                    }
                    Spacer()
                    Button("Voir") { withAnimation(.snappy) { section = .updates } }
                        .buttonStyle(.nyxSecondary)
                        .controlSize(.small)
                }
            }
        }
    }

    private func summaryFigure(_ value: String, _ label: String, _ color: Color) -> some View {
        VStack(spacing: 2) {
            Text(value)
                .scaledFont(size: 19, weight: .semibold, design: .rounded)
                .foregroundStyle(color)
                .monospacedDigit()
            Text(label)
                .scaledFont(size: 9.5)
                .foregroundStyle(NyxColor.fg3)
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: Storage

    private func storage(_ host: Host) -> some View {
        VStack(spacing: 14) {
            Card(title: String(localized: "Systèmes de fichiers"), icon: "internaldrive.fill", tint: NyxColor.ok) {
                if let disks = host.disks, !disks.isEmpty {
                    VStack(spacing: 14) {
                        ForEach(disks) { disk in
                            VStack(spacing: 7) {
                                HStack(alignment: .firstTextBaseline, spacing: 8) {
                                    Text(disk.mount)
                                        .scaledFont(size: 12.5, weight: .semibold, design: .monospaced)
                                        .foregroundStyle(NyxColor.fg)
                                    if !disk.fs.isEmpty {
                                        TagPill(text: disk.fs, tint: NyxColor.fg3)
                                    }
                                    Spacer()
                                    Text(Fmt.pct(disk.pct))
                                        .scaledFont(size: 12, weight: .semibold, design: .rounded)
                                        .foregroundStyle(disk.pct >= 90 ? NyxColor.crit : disk.pct >= 75 ? NyxColor.warn : NyxColor.ok)
                                        .monospacedDigit()
                                }
                                UsageBar(value: disk.pct, height: 6)
                                HStack {
                                    Text(disk.device)
                                        .scaledFont(size: 10, design: .monospaced)
                                        .foregroundStyle(NyxColor.fg3)
                                    Spacer()
                                    Text("\(Fmt.bytes(disk.used)) / \(Fmt.bytes(disk.total)) · \(Fmt.bytes(disk.total - disk.used)) libres")
                                        .scaledFont(size: 10, design: .monospaced)
                                        .foregroundStyle(NyxColor.fg3)
                                }
                            }
                        }
                    }
                } else {
                    EmptyNote(icon: "internaldrive", text: String(localized: "Aucun disque rapporté."))
                }
            }

            Card(title: String(localized: "Santé SMART"), icon: "waveform.path.ecg.rectangle.fill", tint: NyxColor.info) {
                if let smart = host.smart, !smart.isEmpty {
                    VStack(spacing: 12) {
                        ForEach(smart) { disk in
                            smartCard(disk)
                        }
                    }
                } else {
                    EmptyNote(icon: "internaldrive", text: host.kind == "physical" || host.kind == "proxmox"
                              ? String(localized: "SMART n'est pas encore remonté.")
                              : String(localized: "SMART ne concerne que les serveurs physiques."))
                }
            }
        }
    }

    private func smartCard(_ disk: SmartDisk) -> some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 10) {
                IconBadge(systemName: "internaldrive.fill", tint: disk.level.color, size: 32)
                VStack(alignment: .leading, spacing: 2) {
                    Text(disk.model.isEmpty ? disk.device : disk.model)
                        .scaledFont(size: 12.5, weight: .medium)
                        .foregroundStyle(NyxColor.fg)
                        .lineLimit(1)
                    HStack(spacing: 5) {
                        Text(disk.device)
                            .scaledFont(size: 10, design: .monospaced)
                            .foregroundStyle(NyxColor.fg3)
                        if !disk.kind.isEmpty {
                            TagPill(text: disk.kind, tint: NyxColor.fg3)
                        }
                        if let capacity = disk.capacity {
                            TagPill(text: Fmt.bytes(capacity), tint: NyxColor.fg3)
                        }
                    }
                }
                Spacer(minLength: 4)
                StatusPill(level: disk.level, text: disk.healthLabel)
            }
            if let life = disk.lifeLeftPct {
                VStack(spacing: 4) {
                    HStack {
                        Text("Durée de vie restante")
                            .scaledFont(size: 10.5)
                            .foregroundStyle(NyxColor.fg3)
                        Spacer()
                        Text("\(life) %")
                            .scaledFont(size: 10.5, weight: .semibold, design: .rounded)
                            .foregroundStyle(life <= 20 ? NyxColor.crit : life <= 40 ? NyxColor.warn : NyxColor.ok)
                    }
                    UsageBar(value: Double(life), tint: life <= 20 ? NyxColor.crit : life <= 40 ? NyxColor.warn : NyxColor.ok, height: 5)
                }
            }
            HStack(spacing: 14) {
                smLabel(String(localized: "Temp."), Fmt.temperature(disk.tempC.map(Double.init)))
                smLabel(String(localized: "Heures"), disk.powerOnHours.map { Fmt.number($0, digits: 0) } ?? "—")
                smLabel(String(localized: "Secteurs"), Fmt.number(disk.badSectors, digits: 0))
            }
            if !disk.reason.isEmpty {
                Text(disk.reason)
                    .scaledFont(size: 10.5)
                    .foregroundStyle(disk.level.color)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(disk.level.soft, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
        }
        .padding(12)
        .background(Color.white.opacity(0.035), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(Color.white.opacity(0.055), lineWidth: 1)
        )
    }

    private func smLabel(_ label: String, _ value: String) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .scaledFont(size: 9.5)
                .foregroundStyle(NyxColor.fg3)
            Text(value)
                .scaledFont(size: 10.5, weight: .medium, design: .monospaced)
                .foregroundStyle(NyxColor.fg2)
        }
    }

    // MARK: Containers

    private func containers(_ host: Host) -> some View {
        Card(title: String(localized: "Conteneurs Docker"), icon: "shippingbox.fill", tint: NyxColor.ok) {
            if let containers = host.containers, !containers.isEmpty {
                VStack(spacing: 0) {
                    ForEach(containers) { container in
                        HStack(spacing: 10) {
                            StatusDot(level: container.running ? .ok : .off, size: 7)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(container.name)
                                    .scaledFont(size: 12.5, weight: .medium, design: .monospaced)
                                    .foregroundStyle(NyxColor.fg)
                                Text(container.image)
                                    .scaledFont(size: 10)
                                    .foregroundStyle(NyxColor.fg3)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            if container.running {
                                VStack(alignment: .trailing, spacing: 2) {
                                    Text("\(Fmt.number(container.cpuPct, digits: 1)) % · \(Fmt.bytes(container.memUsed))")
                                        .scaledFont(size: 10, design: .monospaced)
                                        .foregroundStyle(NyxColor.fg2)
                                    Text(container.status)
                                        .scaledFont(size: 9)
                                        .foregroundStyle(NyxColor.fg3)
                                        .lineLimit(1)
                                }
                            } else {
                                Text(container.state)
                                    .scaledFont(size: 10)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                        }
                        .padding(.vertical, 10)
                        if container.id != containers.last?.id {
                            Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1).padding(.leading, 17)
                        }
                    }
                }
            } else {
                EmptyNote(icon: "shippingbox", text: String(localized: "Aucun conteneur sur cet hôte."))
            }
        }
    }

    // MARK: Services

    private func services(_ host: Host) -> some View {
        Card(title: String(localized: "Services systemd"), icon: "gearshape.2.fill", tint: NyxColor.info) {
            if let services = host.services, !services.isEmpty {
                VStack(spacing: 0) {
                    ForEach(services) { service in
                        HStack(spacing: 10) {
                            StatusDot(level: service.level, size: 6)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(service.name)
                                    .scaledFont(size: 12, weight: .medium, design: .monospaced)
                                    .foregroundStyle(NyxColor.fg)
                                Text(service.description)
                                    .scaledFont(size: 10)
                                    .foregroundStyle(NyxColor.fg3)
                                    .lineLimit(1)
                            }
                            Spacer()
                            Text(service.sub.isEmpty ? service.active : service.sub)
                                .scaledFont(size: 10, design: .monospaced)
                                .foregroundStyle(service.level.color)
                        }
                        .padding(.vertical, 9)
                        if service.id != services.last?.id {
                            Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1).padding(.leading, 16)
                        }
                    }
                }
            } else {
                EmptyNote(icon: "gearshape.2", text: String(localized: "Aucun service rapporté."))
            }
        }
    }

    // MARK: Updates

    private func updates(_ host: Host) -> some View {
        Card(title: String(localized: "Mises à jour"), icon: "arrow.down.circle.fill", tint: NyxColor.info) {
            HStack(spacing: 8) {
                Button { Task { await store.checkUpdates(host) } } label: {
                    Label(String(localized: "Vérifier"), systemImage: "magnifyingglass")
                        .scaledFont(size: 12, weight: .semibold)
                }
                .buttonStyle(.nyxSecondary)
                .controlSize(.small)
                if host.updates > 0 {
                    Button { Task { await store.updateHost(host) } } label: {
                        Label(String(localized: "Mettre à jour"), systemImage: "arrow.down.circle")
                            .scaledFont(size: 12, weight: .semibold)
                    }
                    .buttonStyle(.nyxPrimary)
                    .tint(NyxColor.accent)
                    .controlSize(.small)
                }
                Spacer()
            }
            if let updates = host.updateList, !updates.isEmpty {
                VStack(spacing: 0) {
                    ForEach(updates) { update in
                        HStack(spacing: 10) {
                            IconBadge(systemName: update.security ? "lock.fill" : "shippingbox.fill",
                                      tint: update.security ? NyxColor.crit : NyxColor.info, size: 30)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(update.name)
                                    .scaledFont(size: 12, weight: .medium, design: .monospaced)
                                    .foregroundStyle(NyxColor.fg)
                                    .lineLimit(1)
                                HStack(spacing: 4) {
                                    Text(update.from.isEmpty ? "—" : update.from)
                                    Image(systemName: "arrow.right")
                                        .scaledFont(size: 8)
                                    Text(update.to)
                                }
                                .scaledFont(size: 10, design: .monospaced)
                                .foregroundStyle(NyxColor.fg3)
                            }
                            Spacer(minLength: 4)
                            if update.security {
                                TagPill(text: String(localized: "sécurité"), tint: NyxColor.crit)
                            }
                        }
                        .padding(.vertical, 9)
                        if update.id != updates.last?.id {
                            Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1).padding(.leading, 40)
                        }
                    }
                }
            } else if host.updates > 0 {
                EmptyNote(icon: "arrow.down.circle", text: String(localized: "\(host.updates) mises à jour en attente."))
            } else {
                EmptyNote(icon: "checkmark.seal.fill", text: String(localized: "Système à jour."))
            }
        }
    }
}
