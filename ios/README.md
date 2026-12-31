# Rivolt iOS

The native iPhone app for Rivolt: the **Now** card, charging-cost
**widgets** (Home Screen and Lock Screen) and **notifications**. It is
read-only: it never sends anything to the truck.

## Installing

Through **TestFlight**, while the app is in internal testing: access is by
invitation from the maintainer, with no public link and no App Store listing
yet (internal testing is limited to 100 testers). You get an invitation email,
install TestFlight from the App Store with the same Apple ID, and accept it.
Builds are uploaded from tagged releases (`ios-v*`).

## Signing in

Tap **Create account or sign in** and a browser sheet opens on **rivolt.dev**, signing in the way
the web app does (Rivolt's own sign-in; the app doesn't see that
password; it asks for it only when you add a passkey). Rivolt then asks one more thing on a confirmation page, "Sign in to
the Rivolt iPhone app?": tap **Continue** and the sheet closes and you are in.
(Cancel, or close the sheet, and nothing happens.) The app keeps a revocable
session token in the iPhone Keychain; sign out removes it, and you can revoke it from
any signed-in device. The token is tied to the server that issued it and is only ever sent
there.

Your Rivian is connected in the app too (Settings, **Rivian account**): its email and password go to your Rivolt server for that one sign-in, as they
do from the web, and neither the app nor the server stores the password. Connecting a different Rivian account than before asks you to sign in to Rivolt
again first.

Under the hood: PKCE plus a one-time code, then a bearer token per server.
rivolt.dev comes back to the app on its Universal Link
(`https://rivolt.dev/app/callback`); any other server on `rivolt://auth`.
Design: the team's `ios-app-design.md` §2.

**Self-hosters:** "Use your own server" on the first screen accepts an https address
and checks it against the server's `/api/app/config`. The server offers app
sign-in only when `RIVOLT_APP_CALLBACK_URL=rivolt://auth` is set (that is the
`app_login` flag); until then "Create account or sign in" is greyed out with the reason.
Notifications in the App Store build come only from rivolt.dev (they need
Rivolt's Apple key); a self-hosted server can sign in and read data, but not
push to that build.

## Building (contributors)

Nobody builds this locally (no heavy local builds on the team's Mac). CI does:
`.github/workflows/ios.yml` generates the project with XcodeGen, then builds and
runs the unit tests on an iOS Simulator with the pinned Xcode, without signing.
Look at the job's summary for the test counts and at the uploaded
`ios-xcresult` artifact when it fails.

The `.xcodeproj` is generated from [`project.yml`](project.yml) and not
checked in (`make project` regenerates it; `make open` also opens it, for
someone who does have Xcode). Look at the uploaded `ios-snapshots` and
`ios-screenshots` artifacts for how the screens render in light and dark.

## Widgets

What charging cost this month and at the last charge, on the Home Screen
(small, medium) and the Lock Screen (circular, rectangular, inline). Truck
status is left to the Rivian app. The widgets are read-only and do nothing when
tapped except open the app. They read the same two things Money does
(`/api/ledger/monthly` and `/api/settings/charging`) on your Rivolt server only,
with the token from the shared Keychain group, and never talk to Rivian. The gas
comparison is shown only when every charge of the month has a price. Figures
older than a day say when they were read. The App Group `group.dev.rivolt.app`
holds only which truck and server the app is using and the last figures shown
(no VIN, name or location), and is cleared on sign-out, on switching server and
when the server refuses the token. The system decides how often a widget
refreshes; Rivolt asks for about once an hour.

## Notifications (push)

After signing in, and only when the server's `/api/app/config` says
`push.apns` is true, Home shows Rivolt's own "Get the cost when a charge
ends" card; "Turn on" raises the iOS prompt, "Not now" is remembered.
Settings → Notifications (Home menu) has the same switches as the web (charge
cost, plug-in reminder, left open and milestones, the last three off until
turned on), and a **Send test notification** button that sends one to your own
iPhones (it works once notifications are on for the phone).

An APNs payload carries only `{id}` and a generic alert: Apple's push service
sees only your phone's push address and a generic 'Rivolt update'; the words are
fetched from Rivolt when it arrives. The Notification
Service Extension (`RivoltNotificationService`) fetches the title and body from
`GET /api/push/notifications/{id}` with the signed-in token, shared through the
Keychain access group, and falls back to the generic alert if that fails. The
entitlements (push, the shared Keychain group) apply to Release builds only, so
the unsigned simulator build in CI is unchanged. Real pushes need the Apple
Developer account (N28).

CI also launches the app with `-rivolt-preview <prompt|notifications|notifications-denied>`
(fixed screens, no network) and uploads simulator screenshots in light and dark
as the `ios-screenshots` artifact.

App Store screenshots come from the `ios-store-screenshots` workflow (label `store-shots` on a PR, or run it by hand). When the GitHub
macOS runners queue, `ios/tools/capture-local.sh OUT_DIR` makes the same set on a Mac (same build, launch arguments, waits and framing);
`ios/store/asc_listing.py --shots-dir OUT_DIR/store` reads the 6.9 inch set from there. Open every picture before any upload.

## QA sign-in (simulator, preview server only)

A Debug build (the `QA_SIGNIN` flag, set in the Debug configuration only) signs in without the browser when the launch environment has
`RIVOLT_QA_SERVER=https://preview.rivolt.dev` and `RIVOLT_QA_TOKEN=<an app session token for a preview account>` (for example
`SIMCTL_CHILD_RIVOLT_QA_TOKEN=... xcrun simctl launch ...`). Any other server is ignored. The token comes from the app's own sign-in flow on a
preview account; never log it. A Debug build needs an ad-hoc signature (`CODE_SIGN_IDENTITY=-`, `CODE_SIGNING_ALLOWED=YES`) to write the Keychain.
CI builds Release and the TestFlight archive and fails if either holds the hook (`ios/check-no-qa-hook.sh`).
