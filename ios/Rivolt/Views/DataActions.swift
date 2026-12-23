import AuthenticationServices
import SwiftUI

// Settings, Data: take the data out, delete old history, delete the account. Each needs a new sign-in first (Auth/StepUp.swift).

/// The button of a confirmed action, saying what it is waiting for.
private struct ConfirmedButton<Value>: View {
    let title: String
    let working: String
    let model: ConfirmedAction<Value>
    var destructive = false
    var disabled = false
    let action: () -> Void

    var body: some View {
        Button(role: destructive ? .destructive : nil, action: action) {
            HStack(spacing: 2 * Theme.unit) {
                if model.busy { ProgressView().tint(Theme.textSecondary) }
                Text(label).foregroundStyle(destructive ? Theme.critical : disabled || model.busy ? Theme.textTertiary : .white)
            }
            .frame(maxWidth: .infinity)
        }
        .modifier(ConfirmedButtonLook(destructive: destructive))
        .disabled(disabled || model.busy)
    }

    private var label: String {
        switch model.phase {
        case .confirming: return "Confirming it's you…"
        case .working: return working
        default: return title
        }
    }
}

private struct ConfirmedButtonLook: ViewModifier {
    let destructive: Bool
    func body(content: Content) -> some View {
        if destructive { content.buttonStyle(ThemeSecondaryButtonStyle()) } else { content.buttonStyle(ThemeButtonStyle()) }
    }
}

private func note(_ text: String, color: Color = Theme.textBody) -> some View {
    Text(text).themeText(.value, color: color).fixedSize(horizontal: false, vertical: true)
}

// MARK: Export

enum ExportFormat: String, CaseIterable, Identifiable {
    case zip, json
    var id: String { rawValue }
    var label: String { self == .zip ? "Spreadsheets (CSV, in a zip)" : "One JSON file" }

    /// Whether the file came whole: a download that broke off must not be handed on as the person's data.
    func isWhole(_ data: Data) -> Bool {
        switch self {
        case .zip: return data.starts(with: [0x50, 0x4B]) && data.suffix(22).starts(with: [0x50, 0x4B, 0x05, 0x06]) // the zip's closing record
        case .json: return (try? JSONSerialization.jsonObject(with: data)) is [String: Any]
        }
    }
}

/// Whether the export screen is still there to hand the file over: without it nothing would ever remove the file.
@MainActor
final class ExportScreen {
    var isOpen = false

    func file(_ data: Data, format: ExportFormat) throws -> ShareFile {
        guard isOpen else { throw ExportBroke() }
        return try ShareFile.export(data, format: format)
    }
}

struct ExportDataView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = ConfirmedAction<ShareFile>()
    @State private var format = ExportFormat.zip
    @State private var file: ShareFile?
    @State private var handedOver = false
    @State private var screen = ExportScreen()

    static let explanation = "Everything Rivolt holds about your driving: drives, charges with their costs, trips, and your settings."
    static let brokeOff = "The download broke off. Confirm again to get a new one."
    static let closed = "Rivolt didn't keep the file. Export again if you need another copy."

    var body: some View {
        SettingsSheet(title: "Export your data") {
            note(Self.explanation)
            if state.isDemo {
                note(StepUpWords.demo, color: Theme.textSecondary)
            } else {
                LabeledBox(title: "File") {
                    Picker("File", selection: $format) { ForEach(ExportFormat.allCases) { Text($0.label).tag($0) } }
                        .pickerStyle(.menu).tint(Theme.textPrimary).frame(minHeight: 44)
                        .disabled(model.busy)
                }
                note(StepUpWords.signInFirst, color: Theme.textSecondary)
                ConfirmedButton(title: "Export", working: "Getting your data…", model: model) { start() }
                    .accessibilityIdentifier("export.start")
                if let problem = model.problem { note(problem, color: Theme.estimate) }
                if handedOver { note(Self.closed, color: Theme.textSecondary) }
            }
        }
        .onAppear { screen.isOpen = true }
        .onDisappear {
            screen.isOpen = false
            if case .done(let f) = model.phase { f.remove(); file = nil; model.reset() }
        }
        .sheet(item: $file, onDismiss: closed) { f in
            ShareFileSheet(file: f) { file = nil }
                .presentationDetents([.medium, .large])
                .followsAppearance()
        }
    }

    private func start() {
        handedOver = false
        let wanted = format, client = state.client, screen = screen
        Task {
            await model.run(.export, flow: state.stepUpFlow(session), deletes: false) { proof in
                let data: Data
                do { data = try await client.exportData(format: wanted.rawValue, proof: proof) } catch let e as URLError where DeleteAnswer.mayHaveRun(e) { throw ExportBroke() }
                // Off the main thread: years of driving are a large file.
                guard await Task.detached(operation: { wanted.isWhole(data) }).value else { throw ExportBroke() }
                return try screen.file(data, format: wanted)
            }
            guard case .done(let f) = model.phase else { return }
            if screen.isOpen { file = f } else { f.remove(); model.reset() }
        }
    }

    private func closed() {
        if case .done(let f) = model.phase { f.remove(); handedOver = true }
        model.reset()
    }
}

struct ExportBroke: LocalizedError {
    var errorDescription: String? { ExportDataView.brokeOff }
}

// MARK: Delete older history

enum DeleteHistory {
    static let title = "Delete older history"
    static let explanation = "Deletes your drives, charges, recorded telemetry and their receipts and notifications from before the first of a month (UTC). It works the same on every plan and can't be undone."

    struct Month: Identifiable, Hashable {
        /// "2026-07", what the server takes.
        let value: String
        /// "July 2026"
        let label: String
        /// The first moment that is kept.
        let start: Date
        var id: String { value }
    }

    /// This month and the `count` before it, newest first, by UTC.
    static func months(now: Date = Date(), count: Int = 36) -> [Month] {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = .gmt
        guard let this = cal.dateInterval(of: .month, for: now)?.start else { return [] }
        let name = DateFormatter()
        name.locale = Locale(identifier: "en_US_POSIX")
        name.timeZone = .gmt
        name.dateFormat = "MMMM yyyy"
        return (0...count).compactMap { back in
            guard let start = cal.date(byAdding: .month, value: -back, to: this) else { return nil }
            let c = cal.dateComponents([.year, .month], from: start)
            return Month(value: String(format: "%04d-%02d", c.year ?? 0, c.month ?? 0), label: name.string(from: start), start: start)
        }
    }

    static func agree(_ m: Month) -> String { "I understand this permanently deletes everything before \(m.label)." }

    static func summary(_ d: DeletedHistory) -> String {
        func n(_ x: Int, _ one: String, _ many: String) -> String { "\(x.formatted()) \(x == 1 ? one : many)" }
        return "Deleted \(n(d.drives, "drive", "drives")), \(n(d.charges, "charge", "charges")) and \(n(d.samples, "telemetry sample", "telemetry samples"))."
    }

    /// What "Check again" found: the oldest data left, against the month that was deleted before.
    enum Check: Equatable { case finished, running, stopped }

    static func check(oldest: Date?, before: Date, sent: Date, now: Date = Date()) -> Check {
        guard let oldest, oldest < before else { return .finished }
        return now.timeIntervalSince(sent) > DeleteAnswer.longestRun ? .stopped : .running
    }

    static func finished(_ m: Month) -> String { "Nothing from before \(m.label) is left." }
    static func stopped(_ m: Month) -> String { "The delete didn't finish: some data from before \(m.label) is still there. Delete again to remove it." }
}

struct DeleteHistoryView: View {
    @Environment(AppState.self) private var state
    @Environment(\.webAuthenticationSession) private var session
    @State private var model = ConfirmedAction<String>()
    @State private var months = DeleteHistory.months()
    @State private var month: DeleteHistory.Month?
    @State private var sure = false
    /// The month of the delete that was sent: the picker may move on meanwhile.
    @State private var sent: DeleteHistory.Month?
    @State private var checking = false
    @State private var checkProblem: String?

    private var chosen: DeleteHistory.Month? { month ?? months.dropFirst(3).first ?? months.first }

    var body: some View {
        SettingsSheet(title: DeleteHistory.title) {
            note(DeleteHistory.explanation)
            if state.isDemo {
                note(StepUpWords.demo, color: Theme.textSecondary)
            } else {
                NavigationLink { ExportDataView().environment(\.inSettings, true) } label: { Text("Export your data first").font(Theme.sans(ThemeTokens.typeValue, .medium)) }
                    .tint(Theme.accent)
                if let chosen, !isUnanswered {
                    LabeledBox(title: "Delete everything before") {
                        Picker("Delete everything before", selection: Binding(get: { chosen }, set: { month = $0; sure = false; model.reset() })) {
                            ForEach(months) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.menu).tint(Theme.textPrimary).frame(minHeight: 44)
                        .disabled(model.busy)
                    }
                    Toggle(isOn: $sure) { note(DeleteHistory.agree(chosen), color: Theme.textPrimary) }
                        .toggleStyle(TermsCheckboxStyle())
                        .disabled(model.busy)
                        .accessibilityIdentifier("delete-history.agree")
                    note(StepUpWords.signInFirst, color: Theme.textSecondary)
                    ConfirmedButton(title: "Delete history before \(chosen.label)", working: "Deleting…", model: model, destructive: true, disabled: !sure) { start(chosen) }
                        .accessibilityIdentifier("delete-history.start")
                }
                switch model.phase {
                case .failed(let why): note(why, color: Theme.estimate)
                case .done(let what): note(what, color: Theme.textPrimary)
                case .noAnswer(let at): unanswered(at)
                default: EmptyView()
                }
            }
        }
    }

    private var isUnanswered: Bool { if case .noAnswer = model.phase { return true } else { return false } }

    @ViewBuilder private func unanswered(_ at: Date) -> some View {
        note(StepUpWords.noAnswer, color: Theme.estimate)
        if let checkProblem { note(checkProblem, color: Theme.estimate) }
        Button(checking ? "Checking…" : "Check again") { Task { await check(at) } }
            .buttonStyle(ThemeSecondaryButtonStyle())
            .disabled(checking)
            .accessibilityIdentifier("delete-history.check")
    }

    private func start(_ m: DeleteHistory.Month) {
        let client = state.client
        sent = m
        checkProblem = nil
        // Runs to its end even if the screen closes.
        Task {
            await model.run(.deleteHistory, flow: state.stepUpFlow(session), deletes: true,
                            check: { _ = try await client.deleteHistory(before: m.value, proof: nil) },
                            act: { DeleteHistory.summary(try await client.deleteHistory(before: m.value, proof: $0)) })
            switch model.phase {
            case .done, .noAnswer:
                sure = false
                state.historyDeleted()
            default: break
            }
        }
    }

    private func check(_ at: Date) async {
        guard let sent else { return }
        checking = true
        checkProblem = nil
        defer { checking = false }
        do {
            switch DeleteHistory.check(oldest: try await state.client.oldestData(), before: sent.start, sent: at) {
            case .finished:
                model.finish(DeleteHistory.finished(sent))
                state.historyDeleted()
            case .stopped: model.fail(DeleteHistory.stopped(sent))
            case .running: break
            }
        } catch { checkProblem = UserFacingError.words(error) }
    }
}

// MARK: Delete account

struct DeleteAccountSheet: View {
    @Environment(AppState.self) private var state
    @Environment(\.dismiss) private var dismiss
    @Environment(\.webAuthenticationSession) private var session
    /// True where the server bills: the sheet then also says to cancel an App Store subscription first (deleting doesn't).
    var billing = false
    @State private var model = ConfirmedAction<Void>()
    @State private var sure = false
    @State private var checking = false

    static let explanation = "Deleting your account removes your drives, charges, settings and connected Rivian from Rivolt, and signs out every device. It can't be undone."
    static let agree = "I understand this permanently deletes my account."
    static let stillThere = "Your account is still here: the delete didn't finish. You can try again."

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 4 * Theme.unit) {
                Text("Delete your account").font(Theme.sans(ThemeTokens.typeHeadline, .semibold, relativeTo: .title3)).foregroundStyle(Theme.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                note(Self.explanation)
                if billing { note(ProCopy.deletionNote) }
                if case .noAnswer = model.phase {
                    note(StepUpWords.noAnswer, color: Theme.estimate)
                    Button(checking ? "Checking…" : "Check again") { Task { await check() } }
                        .buttonStyle(ThemeSecondaryButtonStyle())
                        .disabled(checking)
                        .accessibilityIdentifier("delete-account.check")
                } else {
                    Toggle(isOn: $sure) { note(Self.agree, color: Theme.textPrimary) }
                        .toggleStyle(TermsCheckboxStyle())
                        .disabled(model.busy)
                        .accessibilityIdentifier("delete-account.agree")
                    note(StepUpWords.signInFirst, color: Theme.textSecondary)
                    ConfirmedButton(title: "Delete my account", working: "Deleting your account…", model: model, destructive: true, disabled: !sure) { start() }
                        .accessibilityIdentifier("delete-account.start")
                }
                if let problem = model.problem { note(problem, color: Theme.estimate) }
                Button("Not now") { dismiss() }
                    .buttonStyle(ThemeSecondaryButtonStyle())
                    .disabled(model.busy)
            }
            .padding(6 * Theme.unit)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .themePage()
        .presentationDetents([.medium, .large])
        .interactiveDismissDisabled(model.busy)
    }

    private func start() {
        let client = state.client
        Task {
            await model.run(.deleteAccount, flow: state.stepUpFlow(session), deletes: true,
                            check: { try await client.deleteAccount(proof: nil) },
                            act: { try await state.deleteAccount($0) })
        }
    }

    private func check() async {
        checking = true
        defer { checking = false }
        if await state.recheckAfterDeletion() == .notDeleted { model.fail(Self.stillThere) }
    }
}
