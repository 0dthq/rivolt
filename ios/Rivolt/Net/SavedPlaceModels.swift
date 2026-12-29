import Foundation

/// A place the account saved on the web's planner (`GET /api/settings/planner/favorites`). The app only reads them: a save replaces
/// the whole list, so the app and the web would overwrite each other.
struct SavedPlace: Decodable, Equatable, Identifiable {
    let id: String
    let label: String
    let latitude: Double
    let longitude: Double
    /// The address it was picked by; nil on a place saved before the server kept one.
    var address: String?
}

/// The web's rules for listing them (`web/src/plan/places.ts`).
enum SavedPlaces {
    struct Choice: Equatable, Identifiable {
        let id: String
        let label: String
        let latitude: Double
        let longitude: Double
    }

    /// The web's HOME_LABEL_RADIUS_M.
    static let homeRadiusM = 150.0

    static func atHome(_ latitude: Double, _ longitude: Double, home: HomeLocation?) -> Bool {
        guard let home, home.set else { return false }
        return ChargerPin.distanceM(latitude, longitude, home.latitude, home.longitude) <= homeRadiusM
    }

    /// Every saved place once; one saved at home is left to Home. Places are never merged: a second "CB" says its street or town, or is "CB 2".
    static func choices(_ places: [SavedPlace], home: HomeLocation?) -> [Choice] {
        let list = places.filter { !atHome($0.latitude, $0.longitude, home: home) }
        let count = list.reduce(into: [String: Int]()) { $0[key($1.label), default: 0] += 1 }
        var used = Set(list.map { key($0.label) }.filter { count[$0] == 1 })
        return list.map { p in
            var label = p.label
            if count[key(p.label), default: 0] > 1 {
                if let area = area(p) { label = "\(p.label) · \(area)" }
                var n = 2
                while used.contains(key(label)) { label = "\(p.label) \(n)"; n += 1 }
                used.insert(key(label))
            }
            return Choice(id: p.id, label: label, latitude: p.latitude, longitude: p.longitude)
        }
    }

    private static func key(_ s: String) -> String { s.trimmingCharacters(in: .whitespaces).lowercased() }

    /// The first part of the address that is not the name itself: its street or town.
    private static func area(_ p: SavedPlace) -> String? {
        (p.address ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty && key($0) != key(p.label) }
    }
}
