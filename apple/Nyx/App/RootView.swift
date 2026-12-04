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
        .sheet(isPresented: $store.showSettings) {
            SettingsView()
        }
    }
}

struct SplashView: View {
    @State private var breathe = false

    var body: some View {
        VStack(spacing: 18) {
            NyxMark(size: 92)
                .scaleEffect(breathe ? 1.04 : 0.97)
                .animation(.easeInOut(duration: 1.6).repeatForever(autoreverses: true), value: breathe)
            Text("Nyx")
                .font(.system(size: 34, weight: .bold, design: .rounded))
                .foregroundStyle(NyxColor.fg)
            Text("Homelab, monitoring et inventaire")
                .font(.system(size: 13))
                .foregroundStyle(NyxColor.fg3)
            ProgressView()
                .tint(NyxColor.accent)
                .padding(.top, 6)
        }
        .onAppear { breathe = true }
    }
}

enum AppTab: Hashable, CaseIterable {
    case overview, hosts, probes, map, manager

    var title: String {
        switch self {
        case .overview: return "Aperçu"
        case .hosts: return "Hôtes"
        case .probes: return "Sondes"
        case .map: return "Carte"
        case .manager: return "Manager"
        }
    }

    var icon: String {
        switch self {
        case .overview: return "square.grid.2x2.fill"
        case .hosts: return "server.rack"
        case .probes: return "dot.radiowaves.left.and.right"
        case .map: return "network"
        case .manager: return "shippingbox.fill"
        }
    }
}

struct MainTabs: View {
    @Environment(NyxStore.self) private var store
    @State private var selection: AppTab = .overview

    @ViewBuilder private func content(_ tab: AppTab) -> some View {
        switch tab {
        case .overview: DashboardView()
        case .hosts: HostsView()
        case .probes: ProbesView()
        case .map: MapView()
        case .manager: InventoryView()
        }
    }

    var body: some View {
        Group {
            #if os(macOS)
            NavigationSplitView {
                List {
                    ForEach(AppTab.allCases, id: \.self) { tab in
                        Button {
                            selection = tab
                        } label: {
                            Label(tab.title, systemImage: tab.icon)
                                .font(.system(size: 13, weight: selection == tab ? .semibold : .regular))
                                .foregroundStyle(selection == tab ? NyxColor.accent : NyxColor.fg2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .listRowBackground(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(selection == tab ? NyxColor.accent.opacity(0.14) : Color.clear)
                        )
                    }
                }
                .listStyle(.sidebar)
                .scrollContentBackground(.hidden)
                .background(NyxBackdrop())
                .navigationTitle("Nyx")
                .frame(minWidth: 196)
            } detail: {
                content(selection)
                    .frame(minWidth: 720, minHeight: 540)
            }
            #else
            TabView(selection: $selection) {
                Tab(AppTab.overview.title, systemImage: AppTab.overview.icon, value: AppTab.overview) {
                    content(.overview)
                }
                Tab(AppTab.hosts.title, systemImage: AppTab.hosts.icon, value: AppTab.hosts) {
                    content(.hosts)
                }
                Tab(AppTab.probes.title, systemImage: AppTab.probes.icon, value: AppTab.probes) {
                    content(.probes)
                }
                Tab(AppTab.map.title, systemImage: AppTab.map.icon, value: AppTab.map) {
                    content(.map)
                }
                Tab(AppTab.manager.title, systemImage: AppTab.manager.icon, value: AppTab.manager) {
                    content(.manager)
                }
            }
            .tint(NyxColor.accent)
            .tabBarMinimizeBehavior(.never)
            #endif
        }
        .task(id: store.refreshSeconds) {
            let seconds = store.refreshSeconds
            guard seconds > 0 else { return }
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
                    .font(.system(size: 14, weight: .semibold))
            }
            .accessibilityLabel("Réglages")
        }
    }
}
