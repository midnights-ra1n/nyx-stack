import SwiftUI

/// The Tâches tab: the tasks to tick off, and the deployments under way.
struct WorkView: View {
    @Environment(NyxStore.self) private var store
    @State private var part: Part = .tasks
    @State private var showDone = false

    enum Part: Hashable { case tasks, deployments }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if !store.hasManager && !store.isDemo {
                        LinkServerRow(role: .manager)
                    }
                    Segmented(
                        choices: [Choice(id: Part.tasks, label: String(localized: "Tâches")), Choice(id: .deployments, label: String(localized: "Déploiements"))],
                        selection: $part
                    )
                    switch part {
                    case .tasks: tasks
                    case .deployments: DeploymentsCard(deployments: store.manager?.deployments ?? [], limit: nil)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Tâches")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar { SettingsToolbar(isPresented: $store.showSettings) }
        }
    }

    private var open: [NyxTask] { TaskOrder.open(store.tasks) }
    private var done: [NyxTask] { store.tasks.filter(\.done) }

    private var tasks: some View {
        VStack(spacing: 14) {
            Card(title: String(localized: "À faire"), icon: "checklist", tint: NyxColor.accent, padding: 0, trailing: AnyView(count(open.count))) {
                TaskList(tasks: open, empty: String(localized: "Rien à faire. Profitez-en."))
            }
            if !done.isEmpty {
                Button {
                    withAnimation(.snappy) { showDone.toggle() }
                } label: {
                    HStack {
                        Text(showDone ? String(localized: "Masquer les tâches faites") : String(localized: "Afficher les \(done.count) tâches faites"))
                        Spacer()
                        Image(systemName: showDone ? "chevron.up" : "chevron.down")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.nyxSecondary)
                if showDone {
                    Card(title: String(localized: "Faites"), icon: "checkmark.circle.fill", tint: NyxColor.ok, padding: 0) {
                        TaskList(tasks: done, empty: "")
                    }
                }
            }
        }
        .padding(.top, 0)
    }

    private func count(_ n: Int) -> some View {
        Text("\(n)")
            .scaledFont(size: 12, weight: .semibold, design: .rounded)
            .foregroundStyle(NyxColor.fg2)
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .background(NyxColor.raised, in: Capsule())
            .accessibilityLabel("\(n) tâches")
    }
}

enum TaskOrder {
    /// Open tasks, the most urgent first: late, then by due date, then by title.
    static func open(_ tasks: [NyxTask]) -> [NyxTask] {
        tasks.filter { !$0.done }.sorted { lhs, rhs in
            switch (lhs.due.isEmpty, rhs.due.isEmpty) {
            case (false, true): return true
            case (true, false): return false
            default: return lhs.due == rhs.due ? lhs.title < rhs.title : lhs.due < rhs.due
            }
        }
    }

    static func due(_ task: NyxTask) -> String {
        guard let date = Fmt.date(task.due) else { return task.due }
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "Aujourd'hui") }
        if calendar.isDateInTomorrow(date) { return String(localized: "Demain") }
        if date < Date() && !task.done { return String(localized: "En retard · \(Fmt.day(task.due))") }
        return Fmt.day(task.due)
    }
}

/// Tasks with their tick box, used by the tab and the overview.
struct TaskList: View {
    @Environment(NyxStore.self) private var store
    var tasks: [NyxTask]
    var empty: String

    var body: some View {
        VStack(spacing: 0) {
            ForEach(tasks) { item in
                HStack(alignment: .top, spacing: 12) {
                    Button {
                        Task { await store.setTask(item, done: !item.done) }
                    } label: {
                        Image(systemName: item.done ? "checkmark.circle.fill" : "circle")
                            .scaledFont(size: 20)
                            .foregroundStyle(item.done ? NyxColor.ok : NyxColor.fg3)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .padding(.leading, 4)
                    .padding(.vertical, -10)
                    .accessibilityLabel(item.done ? String(localized: "Marquer comme à faire") : String(localized: "Marquer comme faite"))

                    VStack(alignment: .leading, spacing: 3) {
                        Text(item.title)
                            .scaledFont(size: 14, weight: .medium)
                            .foregroundStyle(item.done ? NyxColor.fg3 : NyxColor.fg)
                            .strikethrough(item.done)
                            .fixedSize(horizontal: false, vertical: true)
                        if !item.description.isEmpty {
                            Text(item.description)
                                .scaledFont(size: 12)
                                .foregroundStyle(NyxColor.fg3)
                                .lineLimit(2)
                        }
                        HStack(spacing: 6) {
                            if !item.due.isEmpty {
                                Label(TaskOrder.due(item), systemImage: "calendar")
                                    .scaledFont(size: 11.5)
                                    .foregroundStyle(item.level == .crit && !item.done ? NyxColor.crit : NyxColor.fg3)
                            }
                            ForEach(item.tagList.prefix(2), id: \.self) { TagPill(text: $0) }
                        }
                    }
                    .padding(.vertical, 2)
                    Spacer(minLength: 0)
                    if !item.done && item.status == "doing" {
                        TagPill(text: String(localized: "En cours"), tint: NyxColor.info)
                    }
                }
                .padding(.trailing, 16)
                .padding(.vertical, 10)
                if item.id != tasks.last?.id {
                    // Under the text: 4 + the 44 pt tick box + 12.
                    RowDivider(leading: 60)
                }
            }
            if tasks.isEmpty && !empty.isEmpty {
                EmptyNote(icon: "checkmark.seal", text: empty)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 8)
            }
        }
        .padding(.bottom, 6)
    }
}

struct DeploymentsCard: View {
    var deployments: [Deployment]
    var limit: Int?

    private var shown: [Deployment] { limit.map { Array(deployments.prefix($0)) } ?? deployments }

    var body: some View {
        Card(title: String(localized: "Déploiements"), icon: "arrow.triangle.branch", tint: NyxColor.accent, padding: 0) {
            VStack(spacing: 0) {
                ForEach(shown) { deploy in
                    HStack(spacing: 12) {
                        StatusDot(level: deploy.statusLevel, size: 8)
                            .frame(width: 20)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(deploy.displayName)
                                .scaledFont(size: 14, weight: .medium)
                                .foregroundStyle(NyxColor.fg)
                                .lineLimit(1)
                            Text(deploy.due.isEmpty ? String(localized: "Créé le \(Fmt.day(deploy.created))") : String(localized: "Prévu le \(Fmt.day(deploy.due))"))
                                .scaledFont(size: 12)
                                .foregroundStyle(NyxColor.fg3)
                        }
                        Spacer(minLength: 8)
                        TagPill(text: deploy.statusLabel, tint: deploy.statusLevel.color)
                    }
                    .padding(.horizontal, 16)
                    .padding(.vertical, 11)
                    .accessibilityElement(children: .combine)
                    if deploy.id != shown.last?.id {
                        RowDivider(leading: 48)
                    }
                }
                if shown.isEmpty {
                    EmptyNote(icon: "arrow.triangle.branch", text: String(localized: "Aucun déploiement."))
                        .padding(.horizontal, 16)
                        .padding(.bottom, 8)
                }
            }
            .padding(.bottom, 4)
        }
    }
}
