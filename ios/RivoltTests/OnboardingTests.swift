import SwiftUI
import XCTest
@testable import Rivolt

private final class OnboardStub: URLProtocol {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request.patient }
    override func startLoading() {
        let resp = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: resp, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"id":"u","username":"sam"}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class OneToken: TokenStore, @unchecked Sendable {
    func token(for server: URL) throws -> String? { "tok" }
    func setToken(_ token: String, for server: URL) throws {}
    func deleteToken(for server: URL) throws {}
}

@MainActor
final class OnboardingTests: XCTestCase {
    private func vehicle() throws -> Vehicle {
        try JSON.decoder().decode(Vehicle.self, from: Data(#"{"id":"v1","vin":"TESTVIN0000000001","name":"R1S","model":"R1S"}"#.utf8))
    }

    private func signedIn() async throws -> AppState {
        let c = URLSessionConfiguration.ephemeral
        c.protocolClasses = [OnboardStub.self]
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "onboard-tests-\(UUID().uuidString)"))
        let s = AppState(tokens: OneToken(), defaults: defaults, session: URLSession(configuration: c))
        await s.bootstrap()
        return s
    }

    func testOnlyAnEmptyListIsNoTruck() throws {
        XCTAssertEqual(Onboarding.gate(vehicles: []), .noTruck)
        XCTAssertEqual(Onboarding.gate(vehicles: [try vehicle()]), .hasTruck)
        XCTAssertEqual(Onboarding.gate(vehicles: nil), .hasTruck, "a failed read shows the app, whose screens say what went wrong")
    }

    func testTheSampleTruckFromAnAccountLeadsBackToTheAccount() async throws {
        let s = try await signedIn()
        XCTAssertEqual(s.phase, .loggedIn(username: "sam"))
        s.enterDemoFromAccount()
        XCTAssertEqual(s.phase, .demo)
        XCTAssertTrue(s.demoResumesAccount)
        s.leaveDemo()
        XCTAssertEqual(s.phase, .loggedIn(username: "sam"))
        XCTAssertFalse(s.demoResumesAccount)
    }

    /// A probe answers once per session: the signed-in answer (the signed-in radar) must not stand in the demo, which reads the demo's own radar.
    func testTheDemoForgetsWhatTheSignedInSessionLearnedOfTheRadar() async throws {
        struct Source: RadarSource {
            func mapsConfig() async throws -> MapsConfig {
                MapsConfig(tiles: .init(radarUrl: "/api/maps/radar/{z}/{x}/{y}.png", radarFrameUrl: "/api/maps/radar/frame",
                                        radarDemoUrl: "/api/demo/radar/{z}/{x}/{y}.png", radarDemoFrameUrl: "/api/demo/radar/frame"))
            }
            func radarFrame() async throws -> RadarFrame { throw URLError(.badServerResponse) }
            func demoRadarFrame() async throws -> RadarFrame { throw URLError(.badServerResponse) }
        }
        let s = try await signedIn()
        await s.radar.probe(source: Source())
        XCTAssertEqual(s.radar.availability, .available)
        s.enterDemoFromAccount()
        XCTAssertEqual(s.radar.availability, .unknown, "asked again, for the demo")
        await s.radar.probe(source: Source(), demo: true)
        XCTAssertEqual(s.radar.availability, .available)
        s.leaveDemo()
        XCTAssertEqual(s.radar.availability, .unknown)
    }

    func testTheDemoFromTheSignInScreenStillLeadsToTheSignInScreen() async throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "onboard-tests-\(UUID().uuidString)"))
        let s = AppState(tokens: NoTokenStore(), defaults: defaults)
        await s.bootstrap()
        XCTAssertEqual(s.phase, .loggedOut)
        s.enterDemoFromAccount()
        XCTAssertNotEqual(s.phase, .demo, "only a signed-in account can open it from here")
        s.enterDemo()
        XCTAssertFalse(s.demoResumesAccount)
        s.leaveDemo()
        XCTAssertEqual(s.phase, .loggedOut)
    }

    func testTheExplanationSaysWhatRivoltDoesWithTheLogin() {
        let e = Onboarding.explanation
        XCTAssertTrue(e.contains("used once, to sign in to Rivian, and is never stored"))
        XCTAssertFalse(([e] + Onboarding.steps).joined().contains("browser"), "the sign-in is in the app")
        XCTAssertTrue(e.contains("can't unlock or control your truck"))
        XCTAssertFalse(e.contains("sign in with your Rivian email and password"), "the old line pointed at the login itself")
    }

    /// The guided step says what the app can't do, names the one-time code, and offers the demo truck.
    func testTheGuidedStepSaysTheAppOnlyReads() {
        XCTAssertEqual(Onboarding.reassurance.joined(separator: " "), "The app only reads. It can't unlock or control your truck. Your Rivian password isn't stored.")
        XCTAssertEqual(Onboarding.demo, "Try the demo truck first")
        XCTAssertEqual(Onboarding.steps.count, 3)
        XCTAssertTrue(Onboarding.steps[1].contains("code"), "the Rivian one-time code step is named")
    }

    /// What appears at once is said before Connect; the trial only to an account that gets one with its first truck.
    func testTheConnectStepSaysWhatAppearsAndWhoGetsTheTrial() {
        XCTAssertTrue(Onboarding.rightAway.contains("right away"))
        XCTAssertEqual(Onboarding.trialLine(for: .trial(endsOn: nil, endsDay: nil)), "30 days free, no card.")
        for plan in [PlanState.off, .free, .pro(source: "grant", periodEnd: nil), .trial(endsOn: Date(), endsDay: "2027-01-30"), .paused(endedOn: nil),
                     .lapsed(endedOn: nil, source: nil), .cancelled(source: "stripe", until: nil), .paymentFailed(source: "stripe", until: nil),
                     .grace(endsDay: "2027-02-06", from: "trial")] {
            XCTAssertNil(Onboarding.trialLine(for: plan), "\(plan)")
        }
    }

    func testTheWordsAreFreeOfBannedOnes() {
        let words = ([Onboarding.title, Onboarding.explanation, Onboarding.sampleCaption, Onboarding.lead, Onboarding.connect, Onboarding.demo, Onboarding.demoCaption,
                      Onboarding.rightAway, Onboarding.trial, FirstScreen.title, FirstScreen.demo, FirstScreen.demoCaption, FirstScreen.start, FirstScreen.startCaption(host: "rivolt.dev"),
                      FirstScreen.ownServer, FirstScreen.ownServerCaption, FirstScreen.independent]
                     + Onboarding.reassurance + Onboarding.steps).joined(separator: " ")
        for banned in ["OK", "Normal", "safe", "secure", "towing", "metered", "exact", "measured", "nofficial"] {
            XCTAssertFalse(words.contains(banned), banned)
        }
    }

    func testRenderTheConnectScreen() throws {
        Theme.registerFonts()
        for scheme in [ColorScheme.light, .dark] {
            let view = NoTruckContent(onConnect: {}, trial: Onboarding.trial, onCheck: {}, onSample: {}, onPro: {})
                .frame(width: 393).background(Theme.background).environment(\.colorScheme, scheme)
            let r = ImageRenderer(content: view)
            r.scale = 2
            let image = try XCTUnwrap(r.uiImage, "no-truck did not render")
            XCTAssertGreaterThan(image.size.height, 100)
            let png = try XCTUnwrap(image.testPNG())
            let file = "no-truck-\(scheme == .dark ? "dark" : "light").png"
            let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
            attachment.name = file
            attachment.lifetime = .keepAlways
            add(attachment)
            if let dir = ProcessInfo.processInfo.environment["SNAPSHOT_DIR"], !dir.isEmpty {
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file))
            }
        }
    }

    /// Looking, none and the tapped (refused) states each draw Check again; the refusal is said in plain words.
    func testCheckAgainStatesRender() throws {
        Theme.registerFonts()
        let refused = VehicleDiscoveryState.notice(forRefresh: APIError.server(status: 429, message: ""))
        XCTAssertEqual(refused, "Checked a moment ago. We'll keep looking.")
        XCTAssertNil(VehicleDiscoveryState.notice(forRefresh: APIError.server(status: 503, message: "", retryAfter: 5)))
        XCTAssertNil(VehicleDiscoveryState.notice(forRefresh: nil))
        for (state, notice, checking) in [(VehicleDiscoveryState.looking, String?.none, false), (.empty, nil, false), (.looking, refused, false), (.looking, nil, true)] {
            let view = NoTruckContent(onConnect: {}, discovery: state.view, notice: notice, checking: checking, onCheck: {}, onSample: {})
                .frame(width: 393).background(Theme.background)
            let image = try XCTUnwrap(ImageRenderer(content: view).uiImage)
            XCTAssertGreaterThan(image.size.height, 100)
        }
        XCTAssertNil(VehicleDiscoveryState.looking.view?.action)
    }
}
