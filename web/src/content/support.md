# Support

Rivolt is run by ZeroDowntime LLC. Email [support@rivolt.dev](mailto:support@rivolt.dev); we aim to reply within a few days. Requests about your data are handled within 30 days, as the [Privacy Policy](/privacy) says. Include the page or screen you were on, never your password.

Bug reports and feature requests are also welcome on [GitHub](https://github.com/apohor/rivolt/issues). Issues are public, so leave out your VIN, address, location and email address.

## Common questions

**What is Rivolt?**
An open-source companion for Rivian owners, with a free demo and Rivolt Pro (new accounts start with a 30-day Pro trial). It records your truck's drives and charges, prices each charge, using what Rivian billed where it billed, otherwise your rate or a labelled estimate, and shows where each figure came from. It works on the web at rivolt.dev and as an iPhone app.

**Is it official?**
No. Rivolt is independent and is not affiliated with, endorsed by or sponsored by Rivian. It reads data through Rivian's undocumented API, which Rivian can change or block at any time, so Rivolt can break.

**How do I connect my truck?**
Sign in to rivolt.dev and add your Rivian account on the Connect step. We recommend adding a second Rivian account as an Authorized Driver and connecting that one, so you can remove Rivolt from the Rivian app at any time. Your Rivian password is used once to sign in and is never stored; what we keep is your Rivian email and an encrypted session token. Details: [Is it safe to connect?](/safe-to-connect)

**I connected, but I don't see my truck or any data.**
The usual cause is a driver account whose invite has not been accepted yet: sign in to the Rivian app on a phone with that account once, then tap Check again in Rivolt. Drives and charges appear as the truck is used.

## Free and Pro

**What is free?**
The demo, with a sample truck: no account and no Rivian sign-in. Exporting everything Rivolt holds and deleting your account are free for every account, always. Recording your own truck is part of Rivolt Pro: accounts created on or after December 16, 2026 (from midnight US Central) start with a 30-day Pro trial, and older accounts have Pro at no charge until November 17, 2027 (accounts created before November 17, 2026) or December 28, 2027 (the others).

**How does the 30-day trial work?**
Accounts created on or after December 16, 2026 get 30 days of Rivolt Pro on their own truck, with no card. The 30 days start when you connect your truck, not when you sign up. When they end, a 7-day grace period starts, with a banner that says when recording stops. After the grace period, recording of your truck pauses until you subscribe. Nothing is deleted: your history stays stored and in your free export, and when you subscribe, recording resumes and everything shows again. Subscribing on the web during the trial starts billing when the trial ends; before your truck is connected the trial has no end date yet, so a web subscription is charged right away. In the iPhone app Apple charges right away, and the remaining trial days are not added on.

**My account was on the free tier before December 16, 2026. What changes?**
You have all of Rivolt Pro at no charge until December 28, 2027 (or the later date in the notice we send, if we move it to give at least 30 days' notice), with no card, and you don't need to do anything. We email you and show a notice in the app at least 30 days before that date. After it you have 7 days to subscribe, then recording of your truck pauses until you do. Nothing is deleted, and the full export stays free. A subscription you already have simply continues.

**I have a founding account. What happens when its free year ends?**
Accounts created before November 17, 2026, when Pro launched, have Pro at no charge until November 17, 2027 (or the later date in the notice we sent, if we moved it to give at least 30 days' notice); we email each of them at least 30 days before it ends. For a founding account whose free year is still running on December 16, 2026, the 30-day trial rules apply when it ends, without a second trial: a 7-day grace period, then recording pauses until you subscribe. Nothing is deleted, the full export stays free, and you can subscribe from the Plan card at any time. A subscription you already have simply continues.

**What does Pro cost?**
Rivolt Pro is $3.99 a month or $34.99 a year. Subscribe on the web or in the iPhone app. It adds unlimited history and trends, range near a temperature, trip planning with charging stops, multi-day plans with hotel and campground overnights, rain or snow likely at your stops on arrival (contiguous US, NOAA RRFS forecast radar), re-plan from where the truck is, plan-vs-actual after a trip, unlimited saved trips, every vehicle shown, and every iPhone widget. Prices are in US dollars; web payments are through Stripe, and Rivolt never sees your card. Web purchases need a US billing address for now.

**What happens if I stop paying?**
Nothing is deleted. If your account still has Pro at no charge, that continues until its date. Otherwise you have 7 days to subscribe when Pro ends, with a banner that says when recording stops, and then recording pauses: your history stays stored and in your free export, and recording resumes and everything shows again if you subscribe again. Cancel on the web from Settings → Account → Plan (it opens Stripe's portal, no questions asked) or on iPhone from your Apple subscriptions. A web payment can be refunded in full within 14 days of it, no questions asked: Settings → Account → Plan → Refund and cancel (once per account; Pro ends right away, nothing is deleted), or email us. Apple handles refunds for purchases made in the app. If Rivolt cannot reach Rivian for 30 consecutive days, or we stop the service, we refund the unused part of your Pro period.

## More questions

**Does Rivolt wake my truck?**
Reading its data can occasionally wake it. When you send a planned trip to your truck, Rivolt may ask Rivian to wake it so the trip arrives. It sends nothing to your truck unless you ask, and it has no controls for locks, climate or charging.

**How do I disconnect Rivolt from my Rivian?**
In Settings → Account, choose Sign out of Rivian; Rivolt stops reading your truck. If you connected an Authorized Driver account, you can also remove that driver in the Rivian app, which cuts access from Rivian's side.

**I signed in with Apple and got an empty account.**
Apple's Hide My Email gives us a relay address, so a first Apple sign-in makes a new account rather than joining your existing one. There is no way to merge the two. To fix it: sign in to the new account with Apple, delete it from Settings → Data (that also tells Apple to forget it), sign in to your real account the way you did before, and use Settings → Security → Apple → Connect Apple. From then on, Apple signs in to your real account. Connecting Apple needs your Rivolt password; an account that signs in only with Google or GitHub can't connect Apple yet.

**Where is my data, and how do I export or delete it?**
Your data is stored on servers we run in the United States. On rivolt.dev, open Settings → Data to download everything as a zip of CSV files or a full JSON backup, or to delete your account. Deleting removes your data; copies can remain in logs for up to 90 days and in backups for up to a year, as the Privacy Policy describes. The iPhone app links to the same page.

## Legal

[Privacy Policy](/privacy) · [Terms](/terms) · [Source code (MIT)](https://github.com/apohor/rivolt)

Rivolt is not affiliated with Rivian.
