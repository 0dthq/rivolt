import SwiftUI

extension View {
    /// `refreshable`, with the reads in a task of their own. iOS cancels the pull's task when the page redraws while it runs, and a read cut off
    /// that way came back as "nothing there": the parked card lost its full-charge line on the first pull. The spinner still waits for the reads.
    func pullToRefresh(_ work: @escaping @MainActor () async -> Void) -> some View {
        refreshable { await Task { @MainActor in await work() }.value }
    }
}
