import SwiftUI
import Charts

enum ManagerSection: String, CaseIterable, Identifiable {
    case summary, ipam, tasks

    var id: String { rawValue }

    var label: String {
        switch self {
        case .summary: return "Synthèse"
        case .ipam: return "IPAM"
        case .tasks: return "Tâches"
        }
    }
}

struct InventoryView: View {
    @Environment(NyxStore.self) private var store
    @State private var section: ManagerSection = .summary
    @State private var managerField = ""
    @State private var saving = false

    private var manager: ManagerOverview? { store.manager }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if manager == nil && !store.isDemo {
                        connectCard
                    } else {
                        header
                        GlassSegmented(
                            choices: ManagerSection.allCases.map { Choice(id: $0, label: $0.label) },
                            selection: $section
                        )
                        switch section {
                        case .summary: summary
                        case .ipam: ipam
                        case .tasks: tasks
                        }
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Manager")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar { SettingsToolbar(isPresented: $store.showSettings) }
            .onAppear {
                if managerField.isEmpty { managerField = store.managerServer }
            }
        }
    }

    // MARK: Connection

    private var connectCard: some View {
        GlassPanel(title: "Relier le manager", icon: "link", tint: NyxColor.info) {
            VStack(alignment: .leading, spacing: 12) {
                Text("Le manager tient l'inventaire, l'IPAM et les tâches. Il tourne sur son propre port, par défaut 8082.")
                    .font(.system(size: 12))
                    .foregroundStyle(NyxColor.fg2)
                    .fixedSize(horizontal: false, vertical: true)
                HStack(spacing: 10) {
                    Image(systemName: "network")
                        .font(.system(size: 12))
                        .foregroundStyle(NyxColor.accent)
                    TextField("http://192.168.1.10:8082", text: $managerField)
                        .font(.system(size: 13))
                        .nyxKeyboard(.url)
                        .foregroundStyle(NyxColor.fg)
                }
                .padding(12)
                .background(NyxColor.bgDeep.opacity(0.35), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).strokeBorder(NyxColor.line, lineWidth: 1))

                Button {
                    saving = true
                    Task {
                        await store.saveConnection(server: store.server, manager: managerField)
                        saving = false
                    }
                } label: {
                    HStack(spacing: 7) {
                        if saving { ProgressView().controlSize(.small).tint(NyxColor.accentInk) }
                        Text("Enregistrer et synchroniser")
                            .font(.system(size: 13, weight: .semibold))
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.glassProminent)
                .tint(NyxColor.accent)
                .disabled(managerField.trimmingCharacters(in: .whitespaces).isEmpty || saving)

                Text("Sans manager, le monitoring reste pleinement utilisable.")
                    .font(.system(size: 10.5))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }

    // MARK: Header

    private var header: some View {
        GlassPanel(padding: 16, radius: 24) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 3) {
                    Text("Inventaire & réseau")
                        .font(.system(size: 21, weight: .semibold, design: .rounded))
                        .foregroundStyle(NyxColor.fg)
                    Text(manager.map { "\($0.hardware) matériels · \($0.virtual) virtuels · \($0.addresses) adresses" } ?? "Manager non relié")
                        .font(.system(size: 11))
                        .foregroundStyle(NyxColor.fg3)
                }
                Spacer()
                VStack(alignment: .trailing, spacing: 3) {
                    StatusPill(level: (manager?.conflicts.contains { $0.level == .crit } ?? false) ? .crit : .ok,
                               text: manager?.linked == true ? "Relié au monitoring" : "Manager seul")
                }
            }
        }
    }

    // MARK: Summary

    private var summary: some View {
        VStack(spacing: 14) {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 12), GridItem(.flexible(), spacing: 12)], spacing: 12) {
                StatTile(label: "Matériel", value: "\(manager?.hardware ?? 0)", sub: "\(manager?.hardware ?? 0) fiches", icon: "server.rack", level: .ok, tint: NyxColor.info)
                StatTile(label: "Virtuel", value: "\(manager?.virtual ?? 0)", sub: "VM et conteneurs", icon: "shippingbox.fill", level: .ok, tint: NyxColor.accent)
                StatTile(label: "Adresses IP", value: "\(manager?.addresses ?? 0)", sub: "\(manager?.subnets.count ?? 0) sous-réseaux", icon: "network", level: (manager?.conflicts.isEmpty ?? true) ? .ok : .warn, tint: NyxColor.ok)
                StatTile(label: "Tâches ouvertes", value: "\(manager?.openTasks ?? 0)", sub: "\(manager?.openInterventions ?? 0) interventions", icon: "checklist", level: (manager?.openTasks ?? 0) > 0 ? .warn : .ok)
            }

            categoriesPanel
            conflictsPanel
            deploymentsPanel
        }
    }

    private var categoriesPanel: some View {
        GlassPanel(title: "Parc par catégorie", icon: "chart.bar.fill", tint: NyxColor.info) {
            if let categories = manager?.categories, !categories.isEmpty {
                Chart(categories) { item in
                    BarMark(
                        x: .value("Total", item.total),
                        y: .value("Catégorie", item.name)
                    )
                    .foregroundStyle(
                        LinearGradient(
                            colors: [NyxColor.accent.opacity(0.55), NyxColor.accent],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    )
                    .cornerRadius(5)
                    .annotation(position: .trailing, alignment: .leading) {
                        Text("\(item.inService)/\(item.total)")
                            .font(.system(size: 9, design: .monospaced))
                            .foregroundStyle(NyxColor.fg3)
                    }

                    BarMark(
                        x: .value("En service", item.inService),
                        y: .value("Catégorie", item.name)
                    )
                    .foregroundStyle(NyxColor.ok.opacity(0.75))
                    .cornerRadius(5)
                }
                .chartXAxis(.hidden)
                .chartYAxis {
                    AxisMarks { _ in
                        AxisValueLabel()
                            .font(.system(size: 10))
                            .foregroundStyle(NyxColor.fg2)
                    }
                }
                .chartPlotStyle { $0.padding(.trailing, 26) }
                .frame(height: CGFloat(categories.count) * 34 + 10)
            } else {
                EmptyNote(text: "Aucune catégorie.")
            }
        }
    }

    private var conflictsPanel: some View {
        GlassPanel(title: "Conflits IPAM", icon: "exclamationmark.triangle.fill", tint: NyxColor.crit) {
            if let conflicts = manager?.conflicts, !conflicts.isEmpty {
                VStack(spacing: 0) {
                    ForEach(conflicts) { conflict in
                        HStack(alignment: .top, spacing: 9) {
                            StatusDot(level: conflict.level, size: 6).padding(.top, 5)
                            Text(conflict.message)
                                .font(.system(size: 12))
                                .foregroundStyle(NyxColor.fg2)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 0)
                        }
                        .padding(.vertical, 8)
                        if conflict.id != conflicts.last?.id {
                            Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1)
                        }
                    }
                }
            } else {
                EmptyNote(icon: "checkmark.seal.fill", text: "Aucun conflit détecté.")
            }
        }
    }

    private var deploymentsPanel: some View {
        GlassPanel(title: "Déploiements", icon: "arrow.triangle.branch", tint: NyxColor.accent) {
            if let deployments = manager?.deployments, !deployments.isEmpty {
                VStack(spacing: 0) {
                    ForEach(deployments) { deploy in
                        HStack(spacing: 9) {
                            StatusDot(level: deploy.level, size: 6)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(deploy.displayName)
                                    .font(.system(size: 12.5, weight: .medium))
                                    .foregroundStyle(NyxColor.fg)
                                Text(Fmt.day(deploy.created))
                                    .font(.system(size: 10))
                                    .foregroundStyle(NyxColor.fg3)
                            }
                            Spacer()
                            TagPill(text: deploy.status.isEmpty ? "planifié" : deploy.status, tint: deploy.level.color)
                        }
                        .padding(.vertical, 8)
                        if deploy.id != deployments.last?.id {
                            Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1)
                        }
                    }
                }
            } else {
                EmptyNote(text: "Aucun déploiement.")
            }
        }
    }

    // MARK: IPAM

    private var ipam: some View {
        VStack(spacing: 14) {
            if let subnets = manager?.subnets, !subnets.isEmpty {
                GlassPanel(title: "Sous-réseaux", icon: "network", tint: NyxColor.info) {
                    VStack(spacing: 16) {
                        ForEach(subnets) { subnet in
                            subnetRow(subnet)
                        }
                    }
                }
            } else {
                GlassPanel(title: "Sous-réseaux", icon: "network") {
                    EmptyNote(text: "Aucun sous-réseau enregistré.")
                }
            }

            if let conflicts = manager?.conflicts, !conflicts.isEmpty {
                conflictsPanel
            }

            GlassPanel(title: "Vue d'ensemble", icon: "square.stack.3d.up.fill", tint: NyxColor.ok) {
                NxyGridLikeRows(rows: [
                    ("Sous-réseaux", "\(manager?.subnets.count ?? 0)"),
                    ("Adresses enregistrées", "\(manager?.addresses ?? 0)"),
                    ("VLAN", "\(manager?.vlans ?? 0)"),
                    ("Déploiements en cours", "\(manager?.runningDeploys ?? 0)"),
                ])
            }
        }
    }

    private func subnetRow(_ subnet: Subnet) -> some View {
        VStack(spacing: 7) {
            HStack(alignment: .firstTextBaseline, spacing: 7) {
                Text(subnet.name)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(NyxColor.fg)
                Text(subnet.cidr)
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(NyxColor.fg3)
                Spacer()
                if let vlan = subnet.vlan, vlan > 0 {
                    TagPill(text: "VLAN \(vlan)", tint: NyxColor.info)
                }
                Text("\(subnet.used)/\(subnet.capacity)")
                    .font(.system(size: 10.5, design: .monospaced))
                    .foregroundStyle(NyxColor.fg2)
            }
            UsageBar(value: subnet.pct, height: 6)
            HStack {
                Text(subnet.gateway.isEmpty ? "—" : "GW \(subnet.gateway)")
                    .font(.system(size: 9.5, design: .monospaced))
                    .foregroundStyle(NyxColor.fg3)
                Spacer()
                Text(Fmt.pct(subnet.pct))
                    .font(.system(size: 9.5, weight: .medium, design: .rounded))
                    .foregroundStyle(subnet.pct >= 85 ? NyxColor.crit : subnet.pct >= 70 ? NyxColor.warn : NyxColor.fg3)
            }
        }
    }

    // MARK: Tasks

    private var tasks: some View {
        let ordered = store.tasks.sorted { lhs, rhs in
            if lhs.done != rhs.done { return !lhs.done }
            if lhs.due != rhs.due { return lhs.due < rhs.due }
            return lhs.title < rhs.title
        }
        return GlassPanel(title: "Tâches", icon: "checklist", tint: NyxColor.accent, padding: 0) {
            VStack(spacing: 0) {
                ForEach(ordered) { item in
                    HStack(alignment: .top, spacing: 11) {
                        Button {
                            Task { await store.setTask(item, done: !item.done) }
                        } label: {
                            Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                                .font(.system(size: 18))
                                .foregroundStyle(item.done ? NyxColor.ok : NyxColor.fg3)
                        }
                        .buttonStyle(.plain)
                        .padding(.top, 1)

                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.title)
                                .font(.system(size: 13, weight: .medium))
                                .foregroundStyle(item.done ? NyxColor.fg3 : NyxColor.fg)
                                .strikethrough(item.done)
                            HStack(spacing: 6) {
                                if !item.due.isEmpty {
                                    Text(dueLabel(item))
                                        .font(.system(size: 10))
                                        .foregroundStyle(item.level == .crit ? NyxColor.crit : NyxColor.fg3)
                                }
                                if !item.tagList.isEmpty {
                                    Text(item.tagList.joined(separator: " · "))
                                        .font(.system(size: 10))
                                        .foregroundStyle(NyxColor.fg3)
                                        .lineLimit(1)
                                }
                            }
                        }
                        Spacer(minLength: 0)
                        if !item.done {
                            TagPill(text: item.status == "doing" ? "en cours" : "à faire", tint: item.status == "doing" ? NyxColor.warn : NyxColor.fg3)
                        }
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                    if item.id != ordered.last?.id {
                        Rectangle().fill(Color.white.opacity(0.055)).frame(height: 1).padding(.leading, 52)
                    }
                }
                if ordered.isEmpty {
                    EmptyNote(text: "Aucune tâche.")
                        .padding(16)
                }
            }
        }
    }

    private func dueLabel(_ task: NyxTask) -> String {
        guard let date = Fmt.date(task.due) else { return task.due }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return "aujourd'hui" }
        if calendar.isDateInTomorrow(date) { return "demain" }
        if date < Date() { return "en retard · \(Fmt.day(task.due))" }
        return Fmt.day(task.due)
    }
}

/// A compact list of label/value rows.
struct NxyGridLikeRows: View {
    var rows: [(String, String)]

    var body: some View {
        VStack(spacing: 9) {
            ForEach(rows.indices, id: \.self) { index in
                HStack {
                    Text(rows[index].0)
                        .font(.system(size: 12))
                        .foregroundStyle(NyxColor.fg3)
                    Spacer()
                    Text(rows[index].1)
                        .font(.system(size: 12, weight: .semibold, design: .rounded))
                        .foregroundStyle(NyxColor.fg)
                }
            }
        }
    }
}
