# Rivolt on the App Store: listing text

The text App Store Connect asks for, kept here so a change is one reviewed PR (growth writes it, DA checks it, the owner pastes it into App Store Connect; **nothing here is submitted by CI**). `check_listing.py` runs in the iOS workflow and fails when a field is over Apple's limit, when the review notes mention a password or hold an email address (this repo is public: demo or review account details go only in App Store Connect's private field), or when a screenshot caption uses a banned word.

Each `##` heading below is one field; its text runs to the next heading.

## Name
Rivolt for Rivian

## Name fallback
Rivolt: EV charge & drive log

## Subtitle
Trip planner & charging costs

## Promotional text
Know what your Rivian charges cost and where each price came from. Drives, range, trip planner, parked drain. 30-day Pro trial, no card. Open source.

## Description
Rivolt is an open-source companion for Rivian owners. It records your truck's drives and charges, prices each charge, using what Rivian billed where it billed, otherwise your rate or a labelled estimate, and shows where each figure came from.

ON YOUR IPHONE
• Now: charge level, range, what the truck is doing and how fresh that reading is, with a switcher if you have more than one truck.
• Activity and Money: every drive with its route and charts, every charge with kWh, cost and the source of the price, and a monthly statement.
• Truck: tire pressures with a plain "Low" below 32 psi or when the truck says so, and parked drain.

HOW IT WORKS
Sign in with your Rivolt account through a browser sheet. To connect your Rivian, you enter its email and password; the password goes to your Rivolt server for that one sign-in and is never stored. The app keeps only a Rivolt sign-in token, which you can revoke from Signed-in devices. We recommend connecting a second Rivian account added as an Authorized Driver, so you can remove Rivolt from the Rivian app at any time. The app sends no commands to your truck (no locks, climate or charging controls). Reading its data can occasionally wake it.

FREE AND PRO
Recording your truck is part of Rivolt Pro, with unlimited history and trends, the trip planner with multi-day plans and overnights, plan-vs-actual and every vehicle. A new account gets a 30-day Pro trial when it connects its first Rivian vehicle; no card is needed and nothing is charged. After the trial, Rivolt Pro is $3.99 a month or $34.99 a year. The demo truck is free to explore without an account. Pro belongs to your Rivolt account: sign in to the app with an account that has Pro and it applies. The app also offers Pro as an in-app subscription, charged by Apple when you buy it; trial days left are not added on. When a new account's trial ends there are 7 more days to subscribe; after that, recording pauses and nothing is deleted. The full export of your data and account deletion stay free.

Estimates are labelled as estimates. Nothing compares your truck with other owners'. There are no ads and no third-party analytics; you can export or delete your data from Settings. The code is open source (MIT) and you can run your own server.

It reads your truck's data through Rivian's mobile API, so it can stop working when Rivian changes things.

Rivolt is an independent app, not affiliated with Rivian Automotive. Rivian is a trademark of Rivian Automotive, Inc.

Terms: https://rivolt.dev/terms · Privacy: https://rivolt.dev/privacy

## Keywords
ev,charge,tracker,road,route,range,log,drive,mileage,battery,stats,widget,home,receipt,expense,kwh

## Support URL
https://rivolt.dev/support

## Marketing URL
https://rivolt.dev

## Privacy Policy URL
https://rivolt.dev/privacy

## What's New
• Trips: a longer trip away from home appears in Activity by itself, with its map, totals and each day. Make your own, rename it, share it as a picture and choose what it shows.
• Round trips show the way there and the way back as two lines with arrows.
• Drive maps: a stretch with lost signal is filled in from the roads where possible, and a drive with limited GPS data says so under its map.
• Drive and charge charts: swipe up or down on one to scroll the page; drag sideways, or hold still, to read it.
• Live: tap Live on Now for more about your truck. While it drives: a map, elevation, efficiency, cost and battery temperature, and with navigation on in the truck, your battery on arrival and next stop. Parked or charging, it shows tire pressures, battery temperature and anything open or unlocked. While it charges, also the power, the cost so far and a graph of the charge.
• A new first screen: try the demo truck, or create an account. You can create it with your email, and reset a forgotten password.
• Now: the charging, driving and parked cards show the most important thing first: when the charge is done, when you arrive, or your range.
• Notifications: plug in the evening before a saved trip; charging at home at your highest rate; when you can drive on from a charge stop. Tapping the notification after a charge opens that charge.
• Trip planner: updating a saved trip keeps its stops and nights, and Leave at is on the clock where the trip starts.
• New icons, plain page titles, and Settings behind the circle with your initial.
• Widgets show charging costs. The charging Live Activity has been removed; charge notifications remain.

## Review notes
Rivolt is an independent companion for Rivian vehicle owners. Tap "Try the demo truck" on the first screen; no account needed (a sample truck with generated data), and it shows Now, Activity, Money, sample trip plans (multi-day plans with overnights are a Pro-tier feature) and Truck. Widgets and push notifications need a real account and a truck, so they are not in the demo. The app sends no commands to vehicles. Sign-in for real owners opens a browser sheet to rivolt.dev.

Pricing: recording a vehicle is part of Rivolt Pro. A new account gets a 30-day Pro trial (no card, nothing charged) that starts when it connects its first vehicle; when the trial ends there is a 7-day grace, then recording pauses and nothing is deleted. Accounts created before this change have Pro at no charge for a limited time, then the same rules. The demo truck, the data export and account deletion are free for everyone. Pro is an auto-renewing subscription (monthly or yearly) bought in the app with in-app purchase, and it can also be bought on the web; either way the app applies it to the signed-in Rivolt account. Account deletion is in the app: the person confirms it in Settings, signs in once more in a browser sheet and taps Continue there. We are available in the United States storefront only, matching our Terms (adults in the United States).

WHERE TO FIND DATA: tap "Try the demo truck" on the first screen. No account is needed; all screens with drives, charges, costs and trips are there. The review account below has no vehicle, so it shows no data.

TO SIGN IN with the review account (its sign-in details are in App Review Information): tap "Create account or sign in" on the first screen, then "Continue" when the iPhone asks, then "Continue with email" in the browser sheet. The page opens on "Create account": tap "Sign in" at the top, enter those details, and tap "Sign in". If the iPhone asks to save them, tap "Not Now". On "Sign in to the Rivolt iPhone app?" tap "Continue". If a Terms screen appears, accept it. The account has no Rivian, so the app shows "Connect your Rivian". This account has complimentary Pro; you can still subscribe in the sandbox.

TO SEE THE SUBSCRIPTION: on that screen tap "Rivolt Pro" (the same sheet is in Settings, the round button at the top right, then Rivolt Pro): it shows the yearly and monthly price, renewal terms, Restore purchases, and Terms and Privacy links. Tap a price: the button below changes from "Choose a plan" to "Subscribe: ..." and opens Apple's purchase sheet. Purchases use the sandbox environment.

ACCOUNT DELETION is in Settings, Data, Delete account: tick the box, tap Delete my account, then sign in once more in the browser sheet and tap Continue. Please note that this really deletes the review account.

## Screenshot captions
Eight shots at 6.9" and one smaller Dynamic Island size (6.3"), dark primary. Each has a short label and a headline at the top, the real screen in a plain phone outline running off the bottom edge, one part of that same screen shown larger over it, and a small footer "Sample truck, generated data" (not on the sign-in card). They go Now driving, Plan, Money, Now charging, Now parked, Activity (a drive), Truck, with the trust card last (owner, Dec 30). The three Now shots are the app's own test fixtures (driving, fast charging, parked), since the demo truck has one state only. No "Pro" mark in any picture or caption (owner, Dec 30): the description and promotional text say what needs a purchase (guideline 2.3.2). The Plan shot's feature is Pro. Its shot is a sample trip on the map with the radar on (the day's real NOAA frame over a sample route) under the headline "See how weather changes your range" and the line "Arrival charge adjusted for cold, wind and rain" (owner, Dec 11). No prices in any shot (they differ by storefront). Demo only: generated data, no real accounts, no Rivian logo, colours or vehicle photos. The order and words match `SHOTS` in `ios/tools/store_shots.py` and `SHOT_ORDER` in `asc_listing.py` (checked by `test_check_listing.py`).
1. Your drive, live: arrival, range and speed
2. See how weather changes your range
3. Your charging costs, month by month
4. Your charge, live: power, time left and cost
5. Your Rivian's charge and range at a glance
6. Each drive: route, speed and energy
7. Know your truck's parked drain
8. The app only reads. It can't unlock or control your truck. Your Rivian password isn't stored.

## Before submitting a version
In this order. The first two are production config (rivolt-infra), not App Store Connect.
1. **Open the review window.** Apple's reviewer buys in the Sandbox, and production refuses Sandbox purchases unless the window is open: in `apps/platform/rivolt/values.yaml` set `RIVOLT_APPLE_IAP_ACCEPT_SANDBOX: "true"`, `RIVOLT_APPLE_IAP_SANDBOX_MIN_BUILD` (the build in review) and `RIVOLT_APPLE_IAP_SANDBOX_ACCOUNTS` (the review account's id only). Have the closing change ready at the same time.
2. Read the three settings live on production.
3. Check the review account signs in and that its Rivolt Pro sheet offers Subscribe; check the review notes step by step.
4. Submit.
5. **After Apple has released the version, close the window** (take the three lines out).

## Other settings
Dec 30 (owner): subtitle "Trip planner & charging costs", a new keyword set and the picture order above replace the ones described below.
Age rating 4+. Category Travel, secondary Navigation (Dec 10: primary category counts for search relevance; Rivian's own app is in Travel and EV trip planners in Navigation, while Utilities listed Rivolt beside screen-mirroring apps). The subtitle names the models descriptively, as the name does with "for Rivian" (Dec 10 rank check: Rivolt was #46 for "rivian" and unranked for "r1s", where only 16 apps match); if review objects, go back to "EV charge costs, range & trips" and drop ev, range and charging from the keywords for stats, battery and efficiency. "Rivian", "R1T", "R1S" and "R2" appear only descriptively. The name is "Rivolt for Rivian" (owner, Dec 4, N92: "name should be short, if you think Rivolt for Rivian allow us to reach the goal - go with it"; this replaces the Nov 28 and Dec 3 name rulings). Why: rank research (Dec 4): every small app that ranks for "rivian" has the word in its name or as the first word of its subtitle, and five live apps use "for Rivian" in the name. Risk: guideline 4.1(c) (another party's brand in the name without approval); Apple enforces it unevenly. If review rejects the name, use the name fallback "Rivolt: EV charge & drive log" and put "Rivian" first in the subtitle ("Rivian charge costs & range", 27); if that is also objected to, "Rivolt" alone and "Costs, range and charging". "Rivian" is never in the keywords (2.3.7, App Store Connect: names of other companies are not allowed there); it appears in the name, the promotional text ("your Rivian charges"), the description and the review notes, always descriptively ("for Rivian", with one closing description line: independent app, not affiliated; owner N93 "OK", Dec 4, after a comparison of eight live Rivian apps: none says that word, none puts a disclaimer in the name, subtitle or promotional text, the review notes keep the plain facts for App Review). Keywords (Dec 13, owner-approved rating and keyword push): dropped generic words (electric, truck, suv, battery, efficiency, drive); added owner intents (road, route, charger, expense, receipt, hotel, home). Rank readings of the current set on the iTunes Search API (US): "rivian cost" #5, "rivian range" #7, "rivian charging" #11, "rivian mileage" #15, "rivian charger" #21, "rivian road trip" #26, "rivian expense" #36, "rivian route" #43, "rivian home charging" #50, "rivian receipt" #63, "rivian hotel" and "ev trip planner" unranked. Keywords skip words already in the name or subtitle (rivolt, rivian, r1s, r1t, r2, charge, costs), since Apple combines words across the fields. Name, subtitle and keywords are version-bound: they go live only with the next app version. The privacy nutrition label is in the readiness notes the lead keeps with the owner's App Store Connect checklist; the app sells Pro as an in-app subscription, so the label has a **Purchases** row (purchase history, linked to the user, used for app functionality, not for tracking), matching `PrivacyInfo.xcprivacy` and the "If you buy Rivolt Pro" section of the privacy policy. This listing describes the product as it is: Pro with a 30-day trial for new accounts (recording is Pro; the demo, export and deletion are free; earlier free accounts keep the free tier), with Pro bought in the app or on the web. If in-app purchase is ever turned off, the Pro paragraph, What's New, the review notes and the label change in the same PR.
