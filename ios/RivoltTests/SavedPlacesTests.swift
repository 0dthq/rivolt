import XCTest
@testable import Rivolt

/// The same cases as the web's places.test.ts.
final class SavedPlacesTests: XCTestCase {
    private func place(_ id: String, _ label: String, _ latitude: Double, _ address: String? = nil) -> SavedPlace {
        SavedPlace(id: id, label: label, latitude: latitude, longitude: -101, address: address)
    }
    private func labels(_ places: [SavedPlace]) -> [String] { SavedPlaces.choices(places, home: nil).map(\.label) }

    func testTheServersListIsReadWithAndWithoutAnAddress() throws {
        let places = try Fixture.decode([SavedPlace].self, "planner_favorites")
        XCTAssertEqual(places.map(\.label), ["Cabin", "Work"])
        XCTAssertEqual(places.map(\.address), ["Cabin, Elm Street, Leavenworth, WA", nil])
        XCTAssertEqual(places[0].latitude, 47.5)
        XCTAssertEqual(places[0].longitude, -120.5)
    }

    func testEachPlaceIsListedOnceAndTheOneAtHomeIsLeftToHome() {
        let home = HomeLocation(set: true, latitude: 44, longitude: -100, label: "Home")
        let list = [place("a", "CB", 45), place("b", "Work", 46), SavedPlace(id: "h", label: "House", latitude: 44, longitude: -100)]
        XCTAssertEqual(SavedPlaces.choices(list, home: home).map(\.id), ["a", "b"])
        XCTAssertEqual(SavedPlaces.choices(list, home: HomeLocation()).map(\.id), ["a", "b", "h"], "no home is set")
    }

    func testTwoOfOneNameAreToldApartByTownOrStreetElseByANumber() {
        XCTAssertEqual(labels([place("a", "CB", 45, "CB, Elm Street, Pierre"), place("b", "cb", 46)]), ["CB · Elm Street", "cb"])
        XCTAssertEqual(labels([place("a", "CB", 45), place("b", "CB", 46), place("c", "CB 2", 47)]), ["CB", "CB 3", "CB 2"])
        XCTAssertEqual(labels([place("a", "CB", 45, "Pierre, SD"), place("b", "CB", 46, "Pierre, SD")]), ["CB · Pierre", "CB 2"])
    }
}
