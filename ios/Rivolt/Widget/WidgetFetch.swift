import Foundation

/// The widget's reads: the month Money shows and the charging settings, on
/// Rivolt's own server only, with the token the app stored for that server.
/// Read-only: no request sends anything to the truck, and nothing here talks to
/// Rivian.
///
/// Nothing is logged, and a redirect is never followed (so the token cannot be
/// sent to another host).
enum WidgetFetch {
    enum Outcome: Equatable {
        case snapshot(WidgetSnapshot)
        /// No token for this server.
        case signedOut
        /// The server said 401 or 403: the session is gone.
        case revoked
        /// Anything else (offline, a server error, an unreadable answer).
        case failed
    }

    /// The two charging settings behind the gas comparison.
    private struct GasWire: Decodable {
        let gasPricePerGallon: Double?
        let comparisonMpg: Double?
    }

    /// A vehicle id goes into a URL path, so only ASCII letters, digits, "-" and "_".
    static func validID(_ s: String) -> Bool {
        !s.isEmpty && s.count <= 64 && s.unicodeScalars.allSatisfy {
            ($0.value < 128) && (CharacterSet.alphanumerics.contains($0) || $0 == "-" || $0 == "_")
        }
    }

    /// A GET to `path` (always under /api/) on `server`, with the bearer token. Nil for anything that
    /// would leave the token's own origin.
    static func request(_ path: String, query: [URLQueryItem] = [], server: URL, token: String) -> URLRequest? {
        guard path.hasPrefix("/api/"), !path.contains("//"), !path.contains("?"), !path.contains("#"),
              let base = URL(string: path, relativeTo: server)?.absoluteURL,
              var parts = URLComponents(url: base, resolvingAgainstBaseURL: false) else { return nil }
        if !query.isEmpty { parts.queryItems = query }
        guard let url = parts.url, url.scheme == "https", url.host?.lowercased() == server.host?.lowercased(), url.port == server.port else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "GET"
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return req
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private enum Reply {
        case ok(Data)
        case gone
        case failed
    }

    private static func get(_ req: URLRequest, session: URLSession) async -> Reply {
        guard let (data, resp) = try? await session.data(for: req, delegate: NoRedirect()),
              let http = resp as? HTTPURLResponse else { return .failed }
        switch http.statusCode {
        case 200: return .ok(data)
        // A 403 for the Terms gate is not a lost session: the widget keeps what it has until the Terms are accepted in the app.
        case 403 where String(data: data, encoding: .utf8)?.contains("terms_required") == true: return .failed
        case 401, 403: return .gone
        default: return .failed
        }
    }

    static func load(store: WidgetStore, tokens: TokenStore = KeychainTokenStore(), session: URLSession = WidgetFetch.makeSession(),
                     clock: Date = .now, timeZone: TimeZone = .current) async -> Outcome {
        // The app writes the server it is signed in to. Without one (not opened since signing in, or cleared on a
        // switch or sign-out) the widget asks nothing: a token for another server must not show that account's figures.
        guard let server = store.server else { return .signedOut }
        guard let token = (try? tokens.token(for: server)) ?? nil else { return .signedOut }
        if store.scoped && store.vehicleID == nil { return .failed }

        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let parts = calendar.dateComponents([.year, .month], from: clock)
        guard let year = parts.year, let number = parts.month,
              // Noon on the 1st, so the month's name is the same in any time zone the widget is drawn in.
              let start = calendar.date(from: DateComponents(year: year, month: number, day: 1, hour: 12)),
              let monthReq = request("/api/ledger/monthly",
                                     query: [URLQueryItem(name: "month", value: String(format: "%04d-%02d", year, number)),
                                             URLQueryItem(name: "tz", value: timeZone.identifier)]
                                         + (store.scoped ? [URLQueryItem(name: "vehicle_id", value: store.vehicleID)] : []),
                                     server: server, token: token),
              let settingsReq = request("/api/settings/charging", server: server, token: token) else { return .failed }

        async let monthReply = get(monthReq, session: session)
        async let settingsReply = get(settingsReq, session: session)
        let (m, c) = await (monthReply, settingsReply)

        let month: LedgerWire
        switch m {
        case .gone: return .revoked
        case .failed: return .failed
        case .ok(let data):
            guard let wire = try? JSON.decoder().decode(LedgerWire.self, from: data) else { return .failed }
            month = wire
        }
        // Without the settings the month is still shown, with no gas comparison.
        var gas: GasWire?
        switch c {
        case .gone: return .revoked
        case .ok(let data): gas = try? JSON.decoder().decode(GasWire.self, from: data)
        case .failed: gas = nil
        }
        return .snapshot(WidgetSnapshot.make(month: month, gasPrice: gas?.gasPricePerGallon ?? 0, mpg: gas?.comparisonMpg ?? 0,
                                             start: start, clock: clock))
    }

    static func makeSession() -> URLSession {
        let c = URLSessionConfiguration.ephemeral
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.timeoutIntervalForRequest = 15
        c.timeoutIntervalForResource = 25
        return URLSession(configuration: c)
    }
}
