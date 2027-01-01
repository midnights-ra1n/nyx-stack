import Foundation

enum NyxAPIError: LocalizedError {
    case badURL
    case unauthorized
    case http(Int, String)
    case network(String)
    case decoding(String)

    var asksCode: Bool {
        if case .http(428, _) = self { return true }
        return false
    }

    var errorDescription: String? {
        switch self {
        case .badURL: return "Adresse invalide. Exemple : http://192.168.1.10:8081"
        case .unauthorized: return String(localized: "Session expirée. Reconnectez-vous.")
        case .http(428, _): return String(localized: "Saisissez le code de votre application d'authentification.")
        case let .http(code, message): return message.isEmpty ? String(localized: "Erreur HTTP \(code)") : message
        case let .network(message): return message
        case .decoding: return String(localized: "Réponse inattendue du serveur. Vérifiez que l'adresse est celle d'un monitoring ou d'un manager Nyx à jour.")
        }
    }
}

/// A thin async client over the Nyx HTTP API. Sessions use the shared cookie store.
struct NyxClient {
    var baseURL: URL

    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()

    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        return e
    }()

    init?(_ raw: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let withScheme = trimmed.contains("://") ? trimmed : "http://" + trimmed
        guard let url = URL(string: withScheme), url.host != nil else { return nil }
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        components.path = components.path.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let clean = components.url else { return nil }
        baseURL = clean
    }

    // MARK: Requests

    private func prepare(_ path: String, method: String, body: Data?) throws -> URLRequest {
        guard let url = URL(string: path, relativeTo: baseURL) else { throw NyxAPIError.badURL }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 20
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func perform(_ request: URLRequest) async throws -> Data {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await URLSession.shared.data(for: request)
        } catch {
            throw NyxAPIError.network(error.localizedDescription)
        }
        guard let http = response as? HTTPURLResponse else { throw NyxAPIError.network(String(localized: "Réponse illisible.")) }
        if http.statusCode == 401 { throw NyxAPIError.unauthorized }
        if !(200..<300).contains(http.statusCode) {
            let message = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? ""
            throw NyxAPIError.http(http.statusCode, message)
        }
        return data
    }

    func get<T: Decodable>(_ path: String) async throws -> T {
        let data = try await perform(try prepare(path, method: "GET", body: nil))
        do { return try Self.decoder.decode(T.self, from: data) }
        catch {
            // The detail is for whoever debugs it, not for the screen.
            print("decode \(path): \(error)")
            throw NyxAPIError.decoding(String(describing: error))
        }
    }

    @discardableResult
    func send(_ path: String, method: String, json: [String: Any]? = nil) async throws -> Data {
        let body = json.flatMap { try? JSONSerialization.data(withJSONObject: $0) }
        return try await perform(try prepare(path, method: method, body: body))
    }

    // MARK: Auth

    func health() async -> Bool {
        guard let url = URL(string: "/api/health", relativeTo: baseURL) else { return false }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 8
        guard let (data, response) = try? await URLSession.shared.data(for: request),
              let http = response as? HTTPURLResponse, http.statusCode == 200 else { return false }
        return String(data: data, encoding: .utf8)?.contains("ok") == true
    }

    func status() async throws -> AuthStatus {
        try await get("/api/auth/status")
    }

    /// `code`: of the authenticator app, for an account that asks for one. Without it, the
    /// server answers 428.
    func login(email: String, password: String, code: String = "") async throws -> AuthStatus {
        let body = try JSONSerialization.data(withJSONObject: ["email": email, "password": password, "code": code])
        _ = try await perform(try prepare("/api/auth/login", method: "POST", body: body))
        return try await status()
    }

    func logout() async {
        _ = try? await send("/api/auth/logout", method: "POST")
    }

    static func clearCookies(for base: URL?) {
        let storage = HTTPCookieStorage.shared
        let cookies = base.map { storage.cookies(for: $0) ?? [] } ?? storage.cookies ?? []
        cookies.forEach(storage.deleteCookie)
    }
}

/// The two servers of Nyx. They share the sign-in API, so the app tells them apart by what
/// they serve, and files an address where it belongs whatever field it was typed in.
enum ServerRole: String, CaseIterable {
    case monitor, manager

    var label: String { self == .monitor ? "monitoring" : "manager" }
    var other: ServerRole { self == .monitor ? .manager : .monitor }
}

extension NyxClient {
    /// Which server this is, from its `/api/overview` (a session is needed).
    func role() async -> ServerRole? {
        guard let data = try? await send("/api/overview", method: "GET"),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return Self.role(ofOverview: json)
    }

    static func role(ofOverview json: [String: Any]) -> ServerRole? {
        if json["hosts_online"] != nil { return .monitor }
        if json["categories"] != nil { return .manager }
        return nil
    }

    /// The monitor this manager is linked to (its Settings, Link). A link through the
    /// Cloudflare relay is left out: the app does not open sealed calls.
    func linkedMonitor() async -> String? {
        guard let data = try? await send("/api/settings/link", method: "GET"),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return Self.monitorAddress(ofLink: json)
    }

    static func monitorAddress(ofLink json: [String: Any]) -> String? {
        let url = (json["url"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        let relayKey = (json["relay_key"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        return url.isEmpty || !relayKey.isEmpty ? nil : url
    }

    /// The other server on the default ports of one machine: 8081 is the monitor, 8082 the manager.
    static func sibling(of raw: String) -> String? {
        guard var parts = URLComponents(string: raw), let port = parts.port, port == 8081 || port == 8082 else { return nil }
        parts.port = port == 8081 ? 8082 : 8081
        return parts.string
    }
}
