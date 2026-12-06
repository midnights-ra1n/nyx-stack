import Foundation

// MARK: - Inventory records

/// The two inventories of the manager, as the web interface names their pages.
enum InventoryKind: String, CaseIterable, Hashable, Identifiable {
    case hardware, virtual

    var id: String { rawValue }
    /// The collection behind `/api/c/…`.
    var collection: String { self == .hardware ? "hardware" : "virtual_assets" }
    /// The page of the web interface, and of the label QR codes: `/hardware/<id>`.
    var webPath: String { rawValue }
    var label: String { self == .hardware ? String(localized: "Matériel") : String(localized: "Virtuel") }
}

/// A record of the manager's inventory, its fields kept as text: the app shows them, it
/// does not compute with them, and a field added on the server simply shows up.
struct InventoryItem: Decodable, Identifiable, Hashable {
    var fields: [String: String] = [:]

    var id: String { self["id"] }
    var name: String { self["name"].isEmpty ? String(localized: "Sans nom") : self["name"] }

    subscript(_ key: String) -> String { fields[key] ?? "" }

    init(_ fields: [String: String]) { self.fields = fields }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: AnyKey.self)
        for key in container.allKeys {
            let name = Self.snake(key.stringValue)
            if let text = try? container.decode(String.self, forKey: key) {
                if !text.isEmpty { fields[name] = text }
            } else if let number = try? container.decode(Double.self, forKey: key) {
                // Zero is what an empty number field holds.
                if number != 0 { fields[name] = number == number.rounded() ? String(Int(number)) : String(number) }
            } else if let flag = try? container.decode(Bool.self, forKey: key) {
                fields[name] = flag ? "oui" : "non"
            }
        }
    }

    /// The client decodes keys from snake_case; the fields keep the server's names.
    static func snake(_ key: String) -> String {
        var out = ""
        for c in key {
            if c.isUppercase { out += "_" + c.lowercased() } else { out.append(c) }
        }
        return out
    }

    var tags: [String] {
        self["tags"].split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }
}

struct InventoryList: Decodable {
    var items: [InventoryItem] = []
}

/// Which record to open: from a list, a label's QR code or a `nyx://` link.
struct ItemRef: Identifiable, Hashable {
    var kind: InventoryKind
    var recordID: String

    var id: String { "\(kind.rawValue)/\(recordID)" }
}

// MARK: - Links

/// The addresses that open a record in the app:
/// - a label's QR code, the record's page on the manager: `https://manager/hardware/<id>`;
/// - `nyx://item/hardware/<id>`;
/// - `nyx://open?url=<that page>`, which the manager's page offers on an iPhone.
enum NyxLink {
    static let scheme = "nyx"

    static func item(from url: URL) -> ItemRef? {
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == Self.scheme {
            if url.host == "open" {
                let inner = URLComponents(url: url, resolvingAgainstBaseURL: false)?
                    .queryItems?.first { $0.name == "url" }?.value
                return inner.flatMap(URL.init(string:)).flatMap(item(from:))
            }
            guard url.host == "item" else { return nil }
            return ref(Array(url.pathComponents.dropFirst()))
        }
        guard scheme == "http" || scheme == "https" else { return nil }
        // The manager may sit under a path prefix behind a proxy: the last two parts count.
        let parts = url.pathComponents.filter { $0 != "/" }
        return ref(Array(parts.suffix(2)))
    }

    /// `nyx://open?url=…`: what the manager's page links to, to hand a record to the app.
    static func open(_ web: URL) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = "open"
        parts.queryItems = [URLQueryItem(name: "url", value: web.absoluteString)]
        return parts.url
    }

    private static func ref(_ parts: [String]) -> ItemRef? {
        guard parts.count == 2, let kind = InventoryKind(rawValue: parts[0]), isRecordID(parts[1]) else { return nil }
        return ItemRef(kind: kind, recordID: parts[1])
    }

    /// PocketBase ids: letters and digits. Anything else (`new`, a path trick) is refused.
    static func isRecordID(_ text: String) -> Bool {
        !text.isEmpty && text.count <= 40 && text.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }
}
