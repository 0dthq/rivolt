# Granting Pro at no charge to one account (`rivolt grant-pro`)

For the few accounts the owner offers a free Pro year (for example video creators). It writes one `entitlements` row with source `grant` and an end
date, and one `admin_audit` row, in one transaction. There is no admin-site button and no HTTP route for it on purpose: a command is smaller, leaves
a record, and adds no surface to attack.

## Running it

Run it where the founding command runs: inside a server pod, which already has the database settings. The operator (lead or owner) does this; an
agent never does, and nothing here needs new access.

```
kubectl -n rivolt exec deploy/rivolt -- /app/rivolt grant-pro --email creator@example.com --until 2027-11-21 --reason "creator program, year one" --dry-run
```

1. Dry run first (`--dry-run`). It prints the masked account, whether the address is verified, every entitlement row the account already has, and
   the plan. It writes nothing.
2. Run the same line without `--dry-run`. It prints the masked account, the end date and the audit row number.
3. The account reads as Pro within about 15 seconds (the plan cache).

Rules the command enforces, each with a message and exit code 1 (nothing written): exactly one account has that sign-in email; it is not the demo
account and not disabled; the end date is after today and at most 400 days ahead; the account has no running Stripe or Apple plan, and no running founding year (grant after it ends: its end-of-year notice would
be wrong), and no trial or earlier grant that already ends at or after the new end date. A flag mistake exits 2 before the database is opened.

The end date is inclusive: Pro lasts until the last second of that UTC day. Nothing is deleted after it. What follows depends on the account
(docs/PRO_ONLY_MODEL.md, section 2):

- **Created before the switch (December 16, 2026), not founding, grant ends on or after December 28, 2027:** the grant is the account's free year.
  Like everyone else it then has the 7-day grace, and recording pauses unless it subscribes.
- **Created before the switch, not founding, grant ends earlier** (for example a creator's year): the account returns to the free tier it had;
  history older than the free window is hidden, not removed.
- **Created on or after the switch, or founding:** the 7-day grace, then recording pauses unless it subscribes.

If the account subscribes during a grant, Stripe takes precedence and billing starts when the grant
ends.

## Revoking

Same command with `--revoke` (dry run first). It ends only a running `grant` row; a paid or founding row is never touched, and a revoke with no running
grant is refused.

```
kubectl -n rivolt exec deploy/rivolt -- /app/rivolt grant-pro --revoke --email creator@example.com --reason "program ended" --dry-run
```

A revoke does not move the first charge of a subscription bought during the grant: its Stripe `trial_end` stays at the old grant end, so the account keeps
Pro and is first charged on that date.

On an account created before the switch, a revoked grant never pauses recording, whatever its dates: the account returns to the free tier it had.

## The record

Each real run adds an `admin_audit` row: action `entitlement.grant` or `entitlement.revoke_grant`, target the account, access label `cli:grant-pro`,
and details `{source, reason, until}`. The reason is one line of at most 200 characters; put no email address or other personal data in it (the command
refuses an `@`). To read them: `SELECT at, action, target_user_id, details FROM admin_audit WHERE action LIKE 'entitlement.%grant' ORDER BY id DESC`.

## What the account is sent

Nothing when a grant is written or revoked, and nothing while it runs, with one exception: the **free year** of an account created before the switch
(the first case above) gets one notice before it ends, by email to a verified address and in the app. The hourly dated-notice job
(`internal/launchnotice/dated.go`, kind `free_year_end`) sends it from 45 days before the end, once per account. If it first sees such a grant with
fewer than 30 days left, it moves the end to 30 days from then, so the promised notice is always given; so do not write a short grant with an end on
or after December 28, 2027 for an older account and expect it to stop on its date. If recording later pauses, the account gets the same one paused
email as any other. A subscriber is told the subscription goes on, and the end is not moved. The notice is sent once: if you extend a free year after it went out, tell the
person yourself. A free year that ended with no notice at all (the job was
down) is noticed as soon as the job runs again and reopened for 30 days, unless the account subscribed. Other grants (a creator's) get no notice before they end. The purchase, payment and renewal emails look at Stripe rows only.
