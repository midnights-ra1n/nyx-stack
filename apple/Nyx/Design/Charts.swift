import SwiftUI
import Charts

/// CPU (filled) and memory (dashed) over the chosen range, with a scrubbable readout.
struct LoadChart: View {
    var points: [SeriesPoint]
    var showsMemory: Bool = true
    var height: CGFloat = 186
    var compact: Bool = false
    @State private var selection: Date?

    private struct Sample: Identifiable {
        var id: TimeInterval { date.timeIntervalSince1970 }
        var date: Date
        var cpu: Double
        var mem: Double
    }

    private var samples: [Sample] {
        points.compactMap { point in
            guard let cpu = point.cpu else { return nil }
            return Sample(date: point.date, cpu: cpu, mem: point.mem ?? 0)
        }
    }

    private func nearest(to date: Date) -> Sample? {
        samples.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }
    }

    var body: some View {
        Chart {
            ForEach(samples) { sample in
                AreaMark(
                    x: .value("Temps", sample.date),
                    y: .value("CPU", sample.cpu)
                )
                .foregroundStyle(
                    LinearGradient(
                        colors: [NyxColor.accent.opacity(0.42), NyxColor.accent.opacity(0.02)],
                        startPoint: .top,
                        endPoint: .bottom
                    )
                )
                .interpolationMethod(.monotone)

                LineMark(
                    x: .value("Temps", sample.date),
                    y: .value("CPU", sample.cpu)
                )
                .foregroundStyle(NyxColor.accent)
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                .interpolationMethod(.monotone)

                if showsMemory {
                    LineMark(
                        x: .value("Temps", sample.date),
                        y: .value("Mémoire", sample.mem)
                    )
                    .foregroundStyle(NyxColor.info.opacity(0.85))
                    .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [4, 3]))
                    .interpolationMethod(.monotone)
                }
            }

            if let selection, let sample = nearest(to: selection) {
                RuleMark(x: .value("Temps", sample.date))
                    .foregroundStyle(.white.opacity(0.16))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                PointMark(x: .value("Temps", sample.date), y: .value("CPU", sample.cpu))
                    .symbolSize(70)
                    .foregroundStyle(NyxColor.accent)
                if showsMemory {
                    PointMark(x: .value("Temps", sample.date), y: .value("Mémoire", sample.mem))
                        .symbolSize(50)
                        .foregroundStyle(NyxColor.info)
                }
            }
        }
        .chartYScale(domain: 0...100)
        .chartXSelection(value: $selection)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: compact ? 3 : 4)) { _ in
                AxisGridLine().foregroundStyle(.white.opacity(0.05))
                AxisValueLabel()
                    .font(.system(size: 9))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: compact ? [0, 50] : [0, 25, 50, 75, 100]) { _ in
                AxisGridLine().foregroundStyle(.white.opacity(0.05))
                AxisValueLabel()
                    .font(.system(size: 9))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
        .chartPlotStyle { plot in
            plot.background(Color.white.opacity(0.012))
        }
        .frame(height: height)
    }
}

/// A tiny line for a row: the shape of the last day at a glance.
struct Sparkline: View {
    var values: [Double]
    var tint: Color = NyxColor.accent
    var height: CGFloat = 30

    var body: some View {
        Chart(values.indices, id: \.self) { index in
            let value = values[index]
            LineMark(
                x: .value("i", index),
                y: .value("v", value)
            )
            .foregroundStyle(tint)
            .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, lineJoin: .round))
            .interpolationMethod(.monotone)
            AreaMark(
                x: .value("i", index),
                y: .value("v", value)
            )
            .foregroundStyle(
                LinearGradient(colors: [tint.opacity(0.25), .clear], startPoint: .top, endPoint: .bottom)
            )
            .interpolationMethod(.monotone)
        }
        .chartXAxis(.hidden)
        .chartYAxis(.hidden)
        .chartYScale(domain: (values.min() ?? 0)...max(values.max() ?? 1, (values.min() ?? 0) + 1))
        .frame(height: height)
        .allowsHitTesting(false)
    }
}

/// The type breakdown of the fleet.
struct KindDonut: View {
    var kinds: [KindCount]
    var size: CGFloat = 132

    var body: some View {
        Chart {
            ForEach(kinds) { item in
                SectorMark(
                    angle: .value("Hôtes", item.count),
                    innerRadius: .ratio(0.64),
                    angularInset: 2.5
                )
                .cornerRadius(4)
                .foregroundStyle(HostGlyph.tint(item.kind))
            }
        }
        .chartLegend(.hidden)
        .frame(width: size, height: size)
        .overlay {
            VStack(spacing: 1) {
                Text("\(kinds.reduce(0) { $0 + $1.count })")
                    .font(.system(size: 23, weight: .semibold, design: .rounded))
                    .foregroundStyle(NyxColor.fg)
                Text("hôtes")
                    .font(.system(size: 9.5))
                    .foregroundStyle(NyxColor.fg3)
            }
        }
    }
}

/// One bar per recent check: green up, red down. Reads like a heartbeat strip.
struct ProbeHistoryBars: View {
    var history: [Bool]
    var height: CGFloat = 22

    var body: some View {
        HStack(alignment: .center, spacing: 2) {
            ForEach(Array(history.suffix(36)).indices, id: \.self) { index in
                let up = Array(history.suffix(36))[index]
                Capsule()
                    .fill(up ? NyxColor.ok.opacity(0.85) : NyxColor.crit)
                    .frame(maxWidth: .infinity)
                    .frame(height: up ? height : height)
                    .opacity(up ? 0.55 : 1)
            }
        }
        .frame(height: height)
        .accessibilityLabel("Derniers contrôles")
    }
}

/// The width of the fleet's day, for the top of the host list.
struct FleetRibbon: View {
    var values: [Double]
    var height: CGFloat = 46

    var body: some View {
        GeometryReader { geo in
            let count = max(values.count, 1)
            let step = geo.size.width / CGFloat(count)
            HStack(alignment: .bottom, spacing: 1.5) {
                ForEach(values.indices, id: \.self) { index in
                    let value = values[index]
                    RoundedRectangle(cornerRadius: 1.5, style: .continuous)
                        .fill(
                            LinearGradient(
                                colors: [NyxColor.accent.opacity(0.9), NyxColor.accent.opacity(0.25)],
                                startPoint: .top,
                                endPoint: .bottom
                            )
                        )
                        .frame(width: max(step - 1.5, 1), height: max(3, geo.size.height * min(value / 100, 1)))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        }
        .frame(height: height)
        .allowsHitTesting(false)
    }
}
