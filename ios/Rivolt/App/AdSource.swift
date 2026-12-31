import AdServices

/// Did a new account come from an Apple ad? When the server asks (once, for an account just made in this app), Apple's attribution
/// token is sent to it (after the Terms are accepted); the server asks Apple. No tracking, no advertising id, and nothing here can stop or slow a sign-in.
enum AdSource {
    static func send(_ me: AuthUser?, client: APIClient,
                     token: @escaping @Sendable () throws -> String = { try AAAttribution.attributionToken() }) async {
        guard me?.adSourceWanted == true, me?.terms?.isRequired != true else { return }
        // Apple's call can block, so it runs off the main actor.
        guard let value = try? await Task.detached(priority: .utility, operation: token).value else { return }
        try? await client.sendAdToken(value)
    }
}
