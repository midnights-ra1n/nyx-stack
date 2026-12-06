import SwiftUI

/// A hand-drawn-looking sketch of the homelab: nodes of the tree, curved dashed links,
/// dots running along them, and a pinch to zoom.
struct MapView: View {
    @Environment(NyxStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var scale: CGFloat = 1
    @State private var baseScale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var baseOffset: CGSize = .zero
    @State private var hostPath: String?
    @State private var infoNode: MapNode?
    @State private var fitted = false
    /// Set when the map opens in a sheet from Hôtes: a Close button stands in for the gear.
    var onClose: (() -> Void)?

    private var sketch: SketchData { buildSketch(store.mapNodes) }

    var body: some View {
        @Bindable var store = store
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    if store.signedOut.contains(.monitor) {
                        LinkServerRow(role: .monitor)
                    }
                    header
                    legend
                    mapSurface
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, NyxMetrics.bottomInset)
            }
            .scrollIndicators(.hidden)
            .background(NyxBackdrop())
            .navigationTitle("Carte")
            .nyxTitle(inline: false)
            .refreshable { await store.refresh() }
            .toolbar {
                if let onClose {
                    ToolbarItem(placement: .cancellationAction) { Button("Fermer", action: onClose) }
                } else {
                    SettingsToolbar(isPresented: $store.showSettings)
                }
            }
            .navigationDestination(item: $hostPath) { id in
                HostDetailView(hostID: id)
            }
            .sheet(item: $infoNode) { node in
                MapNodeSheet(node: node)
                    .nyxDetents(.medium)
                    .presentationDragIndicator(.visible)
                    .presentationBackground { NyxColor.bgDeep }
            }
        }
    }

    // MARK: Header

    private var header: some View {
        Card() {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text("\(store.mapNodes.count) nœuds")
                            .scaledFont(size: 20, weight: .semibold, design: .rounded)
                            .foregroundStyle(NyxColor.fg)
                        Text("Proxmox, VM, conteneurs et liens")
                            .scaledFont(size: 11.5)
                            .foregroundStyle(NyxColor.fg3)
                    }
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        HStack(spacing: 5) {
                            StatusDot(level: alertLevel, size: 6)
                            Text(alertLevel == .ok ? String(localized: "Nominal") : String(localized: "À surveiller"))
                                .scaledFont(size: 10, weight: .semibold)
                                .foregroundStyle(alertLevel == .ok ? NyxColor.ok : NyxColor.warn)
                        }
                        Text("dernière carte \(Fmt.clock(store.lastUpdated))")
                            .scaledFont(size: 9)
                            .foregroundStyle(NyxColor.fg3)
                    }
                }
                if store.mapNodes.isEmpty {
                    EmptyNote(icon: "point.3.connected.trianglepath.dotted", text: String(localized: "Aucun nœud : ajoutez des hôtes ou des sondes."))
                }
            }
        }
    }

    private var alertLevel: NyxLevel {
        if store.mapNodes.contains(where: { $0.level == .crit }) { return .crit }
        if store.mapNodes.contains(where: { $0.level != .ok }) { return .warn }
        return .ok
    }

    private var legend: some View {
        ScrollView(.horizontal) {
            HStack(spacing: 7) {
                ForEach(legendKinds, id: \.self) { kind in
                    HStack(spacing: 5) {
                        Circle()
                            .fill(HostGlyph.tint(kind))
                            .frame(width: 6, height: 6)
                        Text(HostGlyph.label(kind))
                            .scaledFont(size: 10.5, weight: .medium)
                            .foregroundStyle(NyxColor.fg2)
                    }
                    .padding(.horizontal, 9)
                    .padding(.vertical, 5)
                    .background(Color.white.opacity(0.05), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.white.opacity(0.06), lineWidth: 1))
                }
            }
            .padding(.vertical, 2)
        }
        .scrollIndicators(.hidden)
        .nyxBleed()
    }

    private var legendKinds: [String] {
        let unique = Set(store.mapNodes.map(\.type))
        let order = ["internet", "physical", "proxmox", "vm", "ct", "vps", "probe"]
        return order.filter { unique.contains($0) }
    }

    // MARK: Surface

    private var mapSurface: some View {
        let data = sketch
        return GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: NyxMetrics.radius, style: .continuous)
                    .fill(Color.white.opacity(0.022))
                SketchCanvas(
                    sketch: data,
                    scale: scale,
                    offset: offset,
                    reduceMotion: reduceMotion
                ) { node in
                    if store.hosts.contains(where: { $0.id == node.id }) {
                        hostPath = node.id
                    } else {
                        infoNode = node
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: NyxMetrics.radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: NyxMetrics.radius, style: .continuous)
                    .strokeBorder(Color.white.opacity(0.08), lineWidth: 1)
            )
            .contentShape(Rectangle())
            .gesture(
                SimultaneousGesture(
                    MagnificationGesture()
                        .onChanged { value in
                            scale = min(max(baseScale * value, 0.18), 2.4)
                        }
                        .onEnded { _ in baseScale = scale },
                    DragGesture()
                        .onChanged { value in
                            offset = CGSize(
                                width: baseOffset.width + value.translation.width,
                                height: baseOffset.height + value.translation.height
                            )
                        }
                        .onEnded { _ in baseOffset = offset }
                )
            )
            .overlay(alignment: .bottomTrailing) {
                HStack(spacing: 8) {
                    mapButton("minus") {
                        withAnimation(.snappy) {
                            scale = max(0.18, scale - 0.2)
                            baseScale = scale
                        }
                    }
                    mapButton("plus") {
                        withAnimation(.snappy) {
                            scale = min(2.4, scale + 0.2)
                            baseScale = scale
                        }
                    }
                    mapButton("arrow.up.left.and.arrow.down.right") {
                        withAnimation(.snappy) { fit(data, in: geo.size) }
                    }
                }
                .padding(12)
            }
            .overlay(alignment: .topLeading) {
                Text("pinch pour zoomer · glisser pour déplacer")
                    .scaledFont(size: 9)
                    .foregroundStyle(NyxColor.fg3.opacity(0.8))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(.black.opacity(0.25), in: Capsule())
                    .padding(12)
            }
            .onAppear {
                guard !fitted else { return }
                fitted = true
                fit(data, in: geo.size)
            }
        }
        .frame(height: 520)
    }

    private func mapButton(_ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: icon)
                .scaledFont(size: 11, weight: .bold)
                .foregroundStyle(NyxColor.fg2)
                .frame(width: 32, height: 32)
        }
        .buttonStyle(.nyxSecondary)
        .clipShape(Circle())
    }

    private func fit(_ data: SketchData, in size: CGSize) {
        guard data.size.width > 0 else { return }
        let s = min((size.width - 28) / data.size.width, (size.height - 28) / data.size.height, 1)
        scale = max(0.18, s)
        baseScale = scale
        offset = CGSize(
            width: (size.width - data.size.width * scale) / 2,
            height: (size.height - data.size.height * scale) / 2
        )
        baseOffset = offset
    }

    // MARK: Layout

    private func buildSketch(_ raw: [MapNode]) -> SketchData {
        guard !raw.isEmpty else { return SketchData(nodes: [], positions: [:], size: .zero, edges: []) }
        var children: [String: [MapNode]] = [:]
        var roots: [MapNode] = []
        for (index, node) in raw.enumerated() {
            if let parentIndex = node.parent, parentIndex >= 0, parentIndex < raw.count, parentIndex != index {
                children[raw[parentIndex].id, default: []].append(node)
            } else {
                roots.append(node)
            }
        }
        let priority: [String: Int] = ["internet": 0, "physical": 1, "proxmox": 2, "vps": 3, "vm": 4, "ct": 5, "probe": 6]
        roots.sort { (priority[$0.type] ?? 9) < (priority[$1.type] ?? 9) || ((priority[$0.type] ?? 9) == (priority[$1.type] ?? 9) && $0.label < $1.label) }

        var positions: [String: CGPoint] = [:]
        var cursor: CGFloat = 0
        let column: CGFloat = 164
        let row: CGFloat = 132

        func place(_ node: MapNode, depth: Int) -> CGFloat {
            let kids = (children[node.id] ?? []).sorted { $0.label < $1.label }
            let x: CGFloat
            if kids.isEmpty {
                x = cursor
                cursor += column
            } else {
                var xs: [CGFloat] = []
                for kid in kids { xs.append(place(kid, depth: depth + 1)) }
                x = ((xs.first ?? 0) + (xs.last ?? 0)) / 2
            }
            positions[node.id] = CGPoint(x: x, y: CGFloat(depth) * row)
            return x
        }

        for root in roots {
            _ = place(root, depth: 0)
            cursor += column * 0.35
        }

        var edges: [(CGPoint, CGPoint, NyxLevel)] = []
        for (index, node) in raw.enumerated() {
            guard let parentIndex = node.parent, parentIndex >= 0, parentIndex < raw.count, parentIndex != index,
                  let from = positions[raw[parentIndex].id], let to = positions[node.id] else { continue }
            edges.append((CGPoint(x: from.x + 76, y: from.y + 66), CGPoint(x: to.x + 76, y: to.y), node.level))
        }

        let maxX = positions.values.map(\.x).max() ?? 0
        let maxY = positions.values.map(\.y).max() ?? 0
        return SketchData(
            nodes: raw,
            positions: positions,
            size: CGSize(width: maxX + 172, height: maxY + 110),
            edges: edges
        )
    }
}

// MARK: - Canvas

private struct SketchCanvas: View {
    var sketch: SketchData
    var scale: CGFloat
    var offset: CGSize
    var reduceMotion: Bool
    var onTap: (MapNode) -> Void

    var body: some View {
        ZStack(alignment: .topLeading) {
            TimelineView(.animation(minimumInterval: 1 / 24, paused: reduceMotion)) { timeline in
                let phase = timeline.date.timeIntervalSinceReferenceDate
                Canvas { context, _ in
                    for edge in sketch.edges {
                        var path = Path()
                        let midY = (edge.from.y + edge.to.y) / 2
                        path.move(to: edge.from)
                        path.addCurve(
                            to: edge.to,
                            control1: CGPoint(x: edge.from.x, y: midY),
                            control2: CGPoint(x: edge.to.x, y: midY)
                        )
                        context.stroke(
                            path,
                            with: .color(Color(hex: 0xC5D3E5).opacity(0.16)),
                            style: StrokeStyle(lineWidth: 1.4, lineCap: .round)
                        )
                        let dash = StrokeStyle(
                            lineWidth: 1.6,
                            lineCap: .round,
                            dash: [3, 8],
                            dashPhase: reduceMotion ? 0 : -phase.truncatingRemainder(dividingBy: 1) * 22
                        )
                        context.stroke(
                            path,
                            with: .color(edge.2.color.opacity(edge.2 == .ok ? 0.45 : 0.8)),
                            style: dash
                        )
                    }
                }
                .frame(width: sketch.size.width, height: sketch.size.height)
            }

            ForEach(sketch.nodes) { node in
                if let point = sketch.positions[node.id] {
                    MapNodeCard(node: node)
                        .frame(width: 152, height: 66)
                        .position(x: point.x + 76, y: point.y + 33)
                        .onTapGesture { onTap(node) }
                }
            }
        }
        .frame(width: sketch.size.width, height: sketch.size.height, alignment: .topLeading)
        .scaleEffect(scale, anchor: .topLeading)
        .offset(offset)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

struct SketchData {
    var nodes: [MapNode]
    var positions: [String: CGPoint]
    var size: CGSize
    var edges: [(from: CGPoint, to: CGPoint, level: NyxLevel)]
}

private struct MapNodeCard: View {
    var node: MapNode

    private var tint: Color { HostGlyph.tint(node.type) }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Image(systemName: HostGlyph.icon(node.type))
                    .scaledFont(size: 10, weight: .semibold)
                    .foregroundStyle(tint)
                    .frame(width: 20, height: 20)
                    .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                Text(node.label)
                    .scaledFont(size: 11.5, weight: .semibold)
                    .foregroundStyle(NyxColor.fg)
                    .lineLimit(1)
                Spacer(minLength: 2)
                StatusDot(level: node.level, size: 5)
            }
            HStack(spacing: 4) {
                Text(HostGlyph.label(node.type))
                    .scaledFont(size: 8.5, weight: .medium)
                    .foregroundStyle(NyxColor.fg3)
                if let first = node.detail?.values.first {
                    Text("· \(first.1)")
                        .scaledFont(size: 8.5, design: .monospaced)
                        .foregroundStyle(NyxColor.fg3)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 9)
        .padding(.vertical, 8)
        .frame(width: 152, height: 66, alignment: .leading)
        // A box of the diagram: its size is fixed, so its text keeps the default size.
        .dynamicTypeSize(.large)
        .background(NyxColor.surface, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .background(tint.opacity(0.06), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(
                    node.level == .off ? NyxColor.fg3.opacity(0.35) : tint.opacity(0.28),
                    style: StrokeStyle(lineWidth: 1, dash: node.level == .off ? [4, 3] : [])
                )
        )
    }
}

private struct MapNodeSheet: View {
    var node: MapNode
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    Card(padding: 16) {
                        HStack(spacing: 12) {
                            IconBadge(systemName: HostGlyph.icon(node.type), tint: HostGlyph.tint(node.type), size: 42)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(node.label)
                                    .scaledFont(size: 18, weight: .semibold, design: .rounded)
                                    .foregroundStyle(NyxColor.fg)
                                Text(HostGlyph.label(node.type))
                                    .scaledFont(size: 10.5)
                                    .foregroundStyle(NyxColor.fg3)
                            }
                            Spacer()
                            StatusPill(level: node.level)
                        }
                    }
                    if let details = node.detail, !details.values.isEmpty {
                        Card(title: String(localized: "Détails"), icon: "info.circle") {
                            VStack(spacing: 9) {
                                ForEach(details.values.indices, id: \.self) { index in
                                    InfoRow(label: details.values[index].0, value: details.values[index].1)
                                }
                            }
                        }
                    }
                }
                .padding(16)
            }
            .background(NyxBackdrop())
            .navigationTitle("Nœud")
            .nyxTitle(inline: true)
            .toolbar {
                ToolbarItem(placement: .nyxTrailing) {
                    Button("Fermer") { dismiss() }
                }
            }
        }
    }
}
