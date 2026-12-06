import SwiftUI

/// Choosing, ordering and writing the overview's cards. Saves on every change.
struct DashboardCustomizeView: View {
    @State var items: [DashItem]
    var monitor: Bool
    var save: ([DashItem]) -> Void
    var reset: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var confirmReset = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach($items) { $item in
                        row($item)
                    }
                    .onMove { items.move(fromOffsets: $0, toOffset: $1) }
                    .onDelete { offsets in
                        // Only notes are removed; the other cards are hidden instead.
                        items.remove(atOffsets: IndexSet(offsets.filter { items[$0].card == .note }))
                    }
                } footer: {
                    Text("Glissez pour changer l'ordre. Touchez une carte pour l'afficher ou la masquer.")
                }
                Section {
                    Button {
                        items.insert(DashboardLayout.newNote(), at: 0)
                    } label: {
                        Label("Ajouter une note", systemImage: "note.text.badge.plus")
                    }
                    Button("Revenir à l'aperçu d'origine", role: .destructive) { confirmReset = true }
                }
            }
            .environment(\.editMode, .constant(.active))
            .navigationTitle("Personnaliser l'aperçu")
            .nyxTitle(inline: true)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Terminé") { dismiss() }
                }
            }
            .confirmationDialog("Revenir à l'aperçu d'origine ? Vos notes seront effacées.", isPresented: $confirmReset, titleVisibility: .visible) {
                Button("Revenir à l'origine", role: .destructive) {
                    reset()
                    items = DashboardLayout.defaults(monitor: monitor)
                }
            }
            .onChange(of: items) { _, new in save(new) }
        }
        .nyxDetents(.large)
    }

    @ViewBuilder
    private func row(_ item: Binding<DashItem>) -> some View {
        let card = item.wrappedValue.card
        if card == .note {
            VStack(alignment: .leading, spacing: 6) {
                Label("Note", systemImage: card.icon)
                    .font(.subheadline.weight(.medium))
                TextField("Votre texte", text: item.text, axis: .vertical)
                    .lineLimit(2...8)
            }
            .padding(.vertical, 4)
        } else {
            Button {
                item.wrappedValue.visible.toggle()
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: item.wrappedValue.visible ? "checkmark.circle.fill" : "circle")
                        .foregroundStyle(item.wrappedValue.visible ? NyxColor.accent : NyxColor.fg3)
                        .imageScale(.large)
                    Label(card.title, systemImage: card.icon)
                        .foregroundStyle(item.wrappedValue.visible ? NyxColor.fg : NyxColor.fg3)
                    Spacer()
                    if card.fromManager {
                        Text("Manager").font(.caption).foregroundStyle(NyxColor.fg3)
                    }
                }
            }
            .buttonStyle(.plain)
            .accessibilityValue(item.wrappedValue.visible ? Text("Affichée") : Text("Masquée"))
            .deleteDisabled(true)
        }
    }
}
