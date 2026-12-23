import Foundation

extension URLRequest {
    /// For a stand-in server's `canonicalRequest`: the same request without the app's own time limit. The stand-in answers from memory, but on a stalled
    /// machine even that can take longer than the app waits, and the test then sees "took too long" in place of the answer it is about. A test of the
    /// limit itself must not use this.
    var patient: URLRequest {
        var r = self
        r.timeoutInterval = 600
        return r
    }
}
