import SwiftUI

struct RootView: View {
    @Environment(NyxStore.self) private var store

    var body: some View {
        @Bindable var store = store
        ZStack {
            NyxBackdrop()
            switch store.phase {
            case .loading:
                SplashView()
                    .transition(.opacity)
            case .onboarding, .login:
                LoginView()
                    .transition(.opacity.combined(with: .move(edge: .bottom)))
            case .ready:
                MainTabs()
                    .transition(.opacity)
            }
        }
        .animation(.easeInOut(duration: 0.35), value: store.phase)
        .task { await store.bootstrap() }
        // Large text, up to the accessibility sizes the layouts still hold.
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .onOpenURL { store.open($0) }
        .sheet(isPresented: $store.showSettings) {
            SettingsView()
        }
    }
}

struct SplashView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var breathe = false

    var body: some View {
        VStack(spacing: 18) {
            NyxMark(size: 92)
                .scaleEffect(breathe ? 1.04 : 0.97)
                .animation(.easeInOut(duration: 1.6).repeatForever(autoreverses: true), value: breathe)
            Text("Nyx")
                .scaledFont(size: 34, weight: .bold, design: .rounded)
                .foregroundStyle(NyxColor.fg)
            Text("Homelab, monitoring et inventaire")
                .scaledFont(size: 13)
                .foregroundStyle(NyxColor.fg3)
            ProgressView()
                .tint(NyxColor.accent)
                .padding(.top, 6)
        }
        .onAppear { breathe = !reduceMotion }
    }
}

/// The tabs. Which ones show depends on the servers set: five at most, as the tab bar holds.
enum AppTab: Hashable, CaseIterable {
    case overview, hosts, probes, map, inventory, network, work

    var title: String {
        switch self {
        case .overview: return String(localized: "Aperçu")
        case .hosts: return String(localized: "Hôtes")
        case .probes: return String(localized: "Sondes")
        case .map: return String(localized: "Carte")
        case .inventory: return String(localized: "Inventaire")
        case .network: return String(localized: "Réseau")
        case .work: return String(localized: "Tâches")
        }
    }

    var icon: String {
        switch self {
        case .overview: return "square.grid.2x2.fill"
        case .hosts: return "server.rack"
        case .probes: return "dot.radiowaves.left.and.right"
        case .map: return "point.3.connected.trianglepath.dotted"
        case .inventory: return "shippingbox.fill"
        case .network: return "network"
        case .work: return "checklist"
        }
    }

    /// Monitor and manager: the map moves under Hôtes and the network under Inventaire.
    static func shown(monitor: Bool, manager: Bool) -> [AppTab] {
        switch (monitor, manager) {
        case (true, true): return [.overview, .hosts, .probes, .inventory, .work]
        case (false, true): return [.overview, .inventory, .network, .work]
        default: return [.overview, .hosts, .probes, .map]
        }
    }
}

struct MainTabs: View {
    @Environment(NyxStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase

    private var tabs: [AppTab] { AppTab.shown(monitor: store.showsMonitor, manager: store.showsManager) }

    @ViewBuilder private func content(_ tab: AppTab) -> some View {
        switch tab {
        case .overview: DashboardView()
        case .hosts: HostsView()
        case .probes: ProbesView()
        case .map: MapView()
        case .inventory: InventoryView()
        case .network: NetworkView()
        case .work: WorkView()
        }
    }

    var body: some View {
        @Bindable var store = store
        TabView(selection: $store.tab) {
            ForEach(tabs, id: \.self) { tab in
                Tab(tab.title, systemImage: tab.icon, value: tab) { content(tab) }
            }
        }
        .tint(NyxColor.accent)
        .tabBarMinimizeBehavior(.never)
        .onChange(of: tabs, initial: true) { _, now in
            if !now.contains(store.tab) { store.tab = .overview }
        }
        // A scanned label or a nyx:// link: the record opens above whatever tab is on screen.
        .sheet(item: $store.openedItem) { ref in
            NavigationStack {
                ItemDetailView(ref: ref)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button("Fermer") { store.openedItem = nil }
                        }
                    }
            }
            .presentationBackground(NyxColor.bgDeep)
        }
        // Polls only while the app is on screen: no work, no network in the background.
        .task(id: "\(store.refreshSeconds)-\(scenePhase == .active)") {
            let seconds = store.refreshSeconds
            guard seconds > 0, scenePhase == .active else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(seconds))
                if Task.isCancelled { break }
                await store.refresh()
            }
        }
    }
}

/// The gear of every top-level screen.
struct SettingsToolbar: ToolbarContent {
    @Binding var isPresented: Bool

    var body: some ToolbarContent {
        ToolbarItem(placement: .nyxTrailing) {
            Button {
                isPresented = true
            } label: {
                Image(systemName: "gearshape.fill")
                    .scaledFont(size: 14, weight: .semibold)
            }
            .accessibilityLabel("Réglages")
        }
    }
}
