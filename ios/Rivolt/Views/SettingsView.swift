import SwiftUI

/// What Settings lists and in what order, with no view code so a test can see it. It mirrors the web's Settings tabs and names.
enum SettingsLogic {
    enum Row: String, Equatable {
        case plan, notices, rivian, connection, signOut, devices, passkeys, vehicleProfile, primaryVehicle, lease, homeLocation, units, outsideTemperature, chargingRates, offpeak, chargingNetworks, receipts, plannerDefaults, notifications, recaps, statement, r2Month, appearance
        case export, deleteHistory, deleteAccount, privacy, terms, support, acknowledgements

        var title: String {
            switch self {
            case .plan: return "Rivolt Pro"
            case .notices: return "Notices"
            case .rivian: return RivianSignInWords.title
            case .connection: return "Connection details"
            case .signOut: return "Sign out"
            case .devices: return "Signed-in devices"
            case .passkeys: return "Passkeys"
            case .vehicleProfile: return "Vehicle profile"
            case .primaryVehicle: return "Vehicle the free tier shows"
            case .lease: return "Lease"
            case .homeLocation: return "Home location"
            case .units: return "Units"
            case .outsideTemperature: return "Outside temperature"
            case .chargingRates: return "Charging rates"
            case .offpeak: return "Off-peak schedule"
            case .chargingNetworks: return "Charging networks"
            case .receipts: return "Rivian charging receipts"
            case .plannerDefaults: return "Planning and costs"
            case .notifications: return "Notifications"
            case .recaps: return "Recaps and emails"
            case .statement: return "Monthly statement"
            case .r2Month: return "R2 delivery reminder"
            case .appearance: return "Appearance"
            case .export: return "Export your data"
            case .deleteHistory: return "Delete older history"
            case .deleteAccount: return "Delete account"
            case .privacy: return "Privacy policy"
            case .terms: return "Terms"
            case .support: return "Support"
            case .acknowledgements: return "Acknowledgements"
            }
        }

        var symbol: String {
            switch self {
            case .plan: return "sparkles"
            case .notices: return "bell.badge"
            case .rivian: return "key"
            case .connection: return "antenna.radiowaves.left.and.right"
            case .signOut: return "rectangle.portrait.and.arrow.right"
            case .devices: return "macbook.and.iphone"
            case .passkeys: return "person.badge.key"
            case .vehicleProfile: return "car"
            case .primaryVehicle: return "car.2"
            case .lease: return "calendar"
            case .homeLocation: return "house"
            case .units: return "ruler"
            case .outsideTemperature: return "thermometer.medium"
            case .chargingRates: return "bolt"
            case .offpeak: return "moon.stars"
            case .chargingNetworks: return "ev.charger"
            case .receipts: return "doc.plaintext"
            case .plannerDefaults: return "map"
            case .notifications: return "bell"
            case .recaps: return "newspaper"
            case .statement: return "envelope"
            case .r2Month: return "calendar.badge.clock"
            case .appearance: return "circle.lefthalf.filled"
            case .export: return "square.and.arrow.up"
            case .deleteHistory: return "calendar.badge.minus"
            case .deleteAccount: return "trash"
            case .privacy: return "hand.raised"
            case .terms: return "doc.text"
            case .support: return "questionmark.circle"
            case .acknowledgements: return "heart"
            }
        }
    }

    struct Group: Equatable, Identifiable {
        let title: String
        let rows: [Row]
        var id: String { title }
    }

    /// Account, Security, Vehicle, Charging, Trip planner, Notifications (only what this server can send), App, Data and About: the same
    /// groups, in the same order and under the same names as the web's Settings.
    /// "Rivolt Pro" is listed only where the server bills (the account carries a plan); with billing off nothing mentions a plan, except that a
    /// free-tier account still gets its primary-vehicle row (the server limits it however the build bills). `accountOffered`: a real account, not
    /// the demo, which has no mail and no truck of its own to set these for.
    static func groups(notificationsOffered: Bool, planOffered: Bool = false, primaryVehicleOffered: Bool = false, noticesOffered: Bool = false, statementOffered: Bool = false, accountOffered: Bool = false, receiptsOffered: Bool = false) -> [Group] {
        var out = [
            Group(title: "Account", rows: [.rivian, .connection] + (planOffered ? [.plan] : []) + (noticesOffered ? [.notices] : []) + [.signOut]),
            Group(title: "Security", rows: [.devices, .passkeys]),
            Group(title: "Vehicle", rows: [.vehicleProfile] + (primaryVehicleOffered ? [.primaryVehicle] : []) + [.lease, .homeLocation, .units] + (accountOffered ? [.outsideTemperature] : [])),
            Group(title: "Charging", rows: [.chargingRates, .offpeak, .chargingNetworks] + (receiptsOffered ? [.receipts] : [])),
            Group(title: "Trip planner", rows: [.plannerDefaults]),
        ]
        let notify: [Row] = (notificationsOffered ? [.notifications] : []) + (accountOffered ? [.recaps] : [])
            + (statementOffered ? [.statement] : []) + (accountOffered ? [.r2Month] : [])
        if !notify.isEmpty { out.append(Group(title: "Notifications", rows: notify)) }
        out += [
            Group(title: "App", rows: [.appearance]),
            Group(title: "Data", rows: [.export, .deleteHistory, .deleteAccount]),
            Group(title: "About", rows: [.privacy, .terms, .support, .acknowledgements]),
        ]
        return out
    }

    /// The truck the first card asks about: the one Settings was opened for, else the one picked on Now (opened from a drive, which passes none).
    static func truck(opened: String?, picked: String) -> String? { opened ?? (picked.isEmpty ? nil : picked) }

    /// Whether Rivian refuses the truck, after a read of it. A cancelled read (a row was opened over the list) is no answer:
    /// `old` stays, unknown included. A failed one counts as not refused unless an earlier read said otherwise.
    @MainActor
    static func refused(after old: Bool?, read: () async throws -> NowSnapshot?) async -> Bool? {
        do { return try await read().map(AccessRefusedLogic.isRefused) ?? old ?? false }
        catch { return Task.isCancelled ? old : old ?? false }
    }

    /// "Version 0.2.26 (214)", at the bottom.
    static func versionLine(bundle: Bundle = .main) -> String {
        let v = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let b = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "Version \(v) (\(b))"
    }
}

/// Settings: one grouped list, the screens it opens pushed on the same stack (no sheets on sheets), grouped and named as the web's
/// Settings tabs. Opened from the account's circle in the top bar.
struct SettingsView: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    /// The truck the vehicle and notification settings are for.
    var vehicleID: String?

    @AppStorage(AppearanceChoice.storageKey) private var appearance = AppearanceChoice.defaultChoice
    @State private var showDelete = false
    @State private var plan: PlanState = .off
    /// The account is on the free tier (or lapsed) whether or not this build bills: the server limits it either way.
    @State private var primaryVehicleLimited = false
    @State private var freeWindow: FreeWindow = .unknown
    @State private var hasNotices = false
    @State private var statementOffered = false
    /// On, or this server reads receipts for the account: one that is on can be turned off whatever the server does now.
    @State private var receiptsOffered = false
    @State private var rivian: RivianStatus?
    /// Rivian refuses the account this truck, as Now's banner says; nil until the truck's read has answered or failed.
    @State private var refused: Bool?
    @AppStorage("rivolt.selected_vehicle") private var pickedID = ""
    private var themeSwitch: Bool { state.designPreview.contains("theme_switch") }

    var body: some View {
        NavigationStack {
            List {
                // Who is signed in and how the Rivian connection is doing, as the first card of the web's Settings.
                if let name = state.signedInName {
                    let line = AccountMark.rivianLine(rivian, refused: refused)
                    Section {
                        HStack(spacing: 3 * Theme.unit) {
                            AccountAvatar(name: name, size: 44)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(name).themeText(.value, color: Theme.textPrimary).lineLimit(1).truncationMode(.middle)
                                // The line's place is held until the status is read, so the list does not move under a finger.
                                if rivian == nil || line != nil || (refused == nil && rivian?.enabled != false) {
                                    HStack(spacing: 6) {
                                        if let line {
                                            Circle().fill(line.tone == .ok ? Theme.accent : line.tone == .warn ? Theme.estimate : Theme.textTertiary).frame(width: 7, height: 7).accessibilityHidden(true)
                                        }
                                        Text(line?.text ?? " ").themeText(.subline, color: Theme.textSecondary).fixedSize(horizontal: false, vertical: true)
                                    }
                                }
                            }
                        }
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("settings-identity")
                    }
                    .listRowBackground(Theme.card)
                }
                ForEach(SettingsLogic.groups(notificationsOffered: state.notifications.offered, planOffered: plan != .off, primaryVehicleOffered: primaryVehicleLimited, noticesOffered: hasNotices, statementOffered: statementOffered, accountOffered: !state.isDemo, receiptsOffered: receiptsOffered)) { group in
                    Section {
                        ForEach(group.rows, id: \.rawValue) { row in rowView(row) }
                    } header: {
                        Text(group.title).themeText(.label, color: Theme.textTertiary).accessibilityAddTraits(.isHeader)
                    }
                    .listRowBackground(Theme.card)
                }
                Section {
                    Text(SettingsLogic.versionLine()).themeText(.caption, color: Theme.textTertiary)
                        .frame(maxWidth: .infinity)
                }
                .listRowBackground(Color.clear)
            }
            .listStyle(.insetGrouped)
            .scrollContentBackground(.hidden)
            .themePage()
            .navigationTitle("Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.font(Theme.sans(ThemeTokens.typeValue, .medium)).tint(Theme.accent)
                }
            }
            .sheet(isPresented: $showDelete) { DeleteAccountSheet(billing: plan != .off).followsAppearance() }
            // On its own, so no other read holds it back; a failed one keeps the line that was there.
            .task {
                guard !state.isDemo else { return }
                async let next = SettingsLogic.refused(after: refused, read: readNow)
                if let read = try? await state.client.rivianStatus() { rivian = read }
                refused = await next
            }
            .task {
                guard !state.isDemo else { return }
                let me = try? await state.readMe()
                plan = PlanLogic.state(me)
                primaryVehicleLimited = PlanLogic.primaryVehicleLimited(me)
                freeWindow = FreeWindow(me)
                async let statement = try? state.client.statementEmail()
                async let receipts = try? state.client.rivianReceipts()
                hasNotices = !((try? await state.client.notices()) ?? []).isEmpty
                statementOffered = await statement?.available == true
                receiptsOffered = await receipts.map { $0.available || $0.optIn } ?? false
            }
        }
        .environment(\.inSettings, true)
    }

    private func readNow() async throws -> NowSnapshot? {
        guard let id = SettingsLogic.truck(opened: vehicleID, picked: pickedID) else { return nil }
        return try await state.client.vehicleNow(id: id)
    }

    private func label(_ row: SettingsLogic.Row, color: Color = Theme.textPrimary) -> some View {
        SettingsRowLabel(row: row, color: color)
    }

    @ViewBuilder
    private func rowView(_ row: SettingsLogic.Row) -> some View {
        switch row {
        case .plan:
            NavigationLink { ProPaywallView(plan: plan, window: freeWindow) } label: { label(row) }
        case .notices:
            NavigationLink { NoticesView() } label: { label(row) }
        case .rivian:
            NavigationLink { RivianSignInView() } label: { label(row) }
        case .connection:
            NavigationLink { ConnectionDetailsView(diagnostics: state.connection, serverURL: state.serverURL) } label: { label(row) }
        case .signOut:
            Button(role: .destructive) { dismiss(); Task { await state.logout() } } label: { label(row, color: Theme.critical) }
        case .devices:
            NavigationLink { DevicesView() } label: { label(row) }
        case .passkeys:
            NavigationLink { PasskeysView() } label: { label(row) }
        case .vehicleProfile:
            NavigationLink { VehicleProfileView(vehicleID: vehicleID) } label: { label(row) }
        case .primaryVehicle:
            NavigationLink { PrimaryVehicleView() } label: { label(row) }
        case .lease:
            NavigationLink { LeaseSettingsView(vehicleID: vehicleID) } label: { label(row) }
        case .homeLocation:
            NavigationLink { HomeLocationView(vehicleID: vehicleID) } label: { label(row) }
        case .units:
            NavigationLink { UnitsView() } label: { label(row) }
        case .outsideTemperature:
            NavigationLink { OutsideTemperatureView() } label: { label(row) }
        case .chargingRates:
            NavigationLink { ChargingRatesView() } label: { label(row) }
        case .offpeak:
            NavigationLink { OffpeakView() } label: { label(row) }
        case .chargingNetworks:
            NavigationLink { ChargingNetworksView() } label: { label(row) }
        case .receipts:
            NavigationLink { RivianReceiptsView() } label: { label(row) }
        case .plannerDefaults:
            NavigationLink { PlannerDefaultsView() } label: { label(row) }
        case .notifications:
            NavigationLink {
                NotificationSettingsView(manager: state.notifications)
            } label: { label(row) }
        case .statement:
            NavigationLink { StatementEmailView() } label: { label(row) }
        case .recaps:
            NavigationLink { RecapSettingsView() } label: { label(row) }
        case .r2Month:
            NavigationLink { R2MonthView() } label: { label(row) }
        case .appearance:
            // With the theme switch (design_preview key theme_switch): Auto, Light and Dark side by side, as on the web's App group.
            if themeSwitch {
                AppearancePicker()
            } else {
                Picker(selection: $appearance) {
                    ForEach(AppearanceChoice.allCases) { Text($0.title).tag($0) }
                } label: { label(row) }
                .pickerStyle(.menu)
                .tint(Theme.textSecondary)
            }
        case .export:
            NavigationLink { ExportDataView() } label: { label(row) }
        case .deleteHistory:
            NavigationLink { DeleteHistoryView() } label: { label(row) }
        case .deleteAccount:
            Button(role: .destructive) { showDelete = true } label: { label(row, color: Theme.critical) }
        case .privacy:
            Link(destination: state.serverURL.appending(path: "privacy")) { label(row) }
        case .terms:
            Link(destination: state.serverURL.appending(path: "terms")) { label(row) }
        case .support:
            Link(destination: state.serverURL.appending(path: "support")) { label(row) }
        case .acknowledgements:
            NavigationLink { AcknowledgementsView() } label: { label(row) }
        }
    }
}

/// The passkeys on the account: the list, adding one to this phone, renaming and removing one.
struct PasskeysView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = PasskeysModel()
    @State private var removing = ConfirmedAction<String>()

    var body: some View {
        SettingsStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                    PasskeysSection(model: model, removing: removing, canChange: !state.isDemo, onRemove: remove, onRename: rename,
                                    onReload: { Task { await model.load(source: state.client) } })
                    if case .loaded(let list) = model.phase, !state.isDemo {
                        AddPasskeySection(full: list.max.map { list.passkeys.count >= $0 } ?? false) { await model.load(source: state.client) }
                    }
                    if model.phase == .off {
                        Text("Passkeys aren't turned on for this server.").themeText(.value, color: Theme.textSecondary)
                    }
                }
                .padding(4 * Theme.unit)
            }
            .themePage()
            .navigationTitle("Passkeys")
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Theme.bar, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .confirmationAction) { SheetDoneButton() } }
        }
        .task { await model.load(source: state.client) }
    }

    private func rename(_ p: PasskeyEntry, to label: String) {
        let client = state.client
        Task { await model.rename(p, to: label, source: client) { try await client.renamePasskey(id: $0, label: $1) } }
    }

    /// Runs to its end even if the screen closes.
    private func remove(_ p: PasskeyEntry) {
        let client = state.client, flow = state.stepUpFlow(session)
        Task {
            await removing.run(.removePasskey, flow: flow, deletes: false) { proof in
                // One already gone counts as removed.
                do { try await client.removePasskey(id: p.id, proof: proof) } catch APIError.server(404, _, _) {}
                return p.label
            }
            await model.load(source: client)
        }
    }
}

/// A Settings row's icon and name. Not a `Label`: at accessibility text sizes a `Label` in a list moves the icon above the name and wraps the
/// name back to the row's outer edge, left of the card's text inset, so "Signed-in devices" clipped to "Signed- / evices" and long words broke
/// mid-word. This keeps the name in its own column, wrapping whole words inside the inset; at accessibility sizes the icon (which only repeats
/// the name) is left out so the name gets the full width.
struct SettingsRowLabel: View {
    let row: SettingsLogic.Row
    var color: Color = Theme.textPrimary
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var iconWidth: CGFloat = 28

    var body: some View {
        HStack(alignment: .center, spacing: 3 * Theme.unit) {
            if !typeSize.isAccessibilitySize {
                Image(systemName: row.symbol).imageScale(.large)
                    .foregroundStyle(color == Theme.textPrimary ? Theme.textSecondary : color)
                    .frame(width: iconWidth, alignment: .center)
                    .accessibilityHidden(true)
            }
            Text(row.title).themeText(.value, color: color)
                .multilineTextAlignment(.leading)
                // A one-word name that is wider than the row shrinks to fit rather than breaking inside the word; names with spaces wrap at the spaces.
                .lineLimit(row.title.contains(" ") ? nil : 1)
                .minimumScaleFactor(0.5)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}
