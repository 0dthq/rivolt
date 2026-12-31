# Contributing to Rivolt

Thanks for your interest. Rivolt is early-stage and moving fast, so contributor workflow is intentionally simple.

## Before opening a PR

1. **Open an issue first** for anything non-trivial. We'll agree on scope before you spend time.
2. **One concern per PR.** Smaller is easier to review.
3. **No AI-only PRs.** You're welcome to use AI to draft code, but you own the result — read it, test it, and be ready to defend every line.
4. **A change people will notice gets a release note** in its own file, `release-notes/next/<short-name>.md`: one `- ` line, in plain words for users (iPhone ones start `- iPhone:`). The release puts the files together by itself (`.github/ci/release-notes.sh`); nothing else to edit. A note file whose words change after its release counts as new and is printed again.

## Local setup

Go: `go test ./internal/<package>/...` for the package you changed. Before a push, `make precheck` checks the parts you changed in about a minute: the rule and contract tests, gofmt, vet, lint, types, the changed packages' tests and the web bundle limits (not the full suites, the database tests or the browser tests; CI runs those). `make hooks` runs it on every `git push`. Web: `cd web && npm ci && npm run dev` (Vite dev server), `npm run lint`, and `npx vitest run <files>`.

## Web changes and e2e

- **No stacked PRs.** One PR off `main`; CI only runs against `main`, so a stacked branch gets no checks.
- Unit tests: `cd web && npx vitest run <the files you changed>`.
- A browser test is for what needs a browser: layout, touch, the map, scrolling, Safari. The rest is a component or unit test. The run page says how many seconds of browser tests a PR adds (`test-report`); over 30 s, say in the PR why a cheaper test is not enough.
- Playwright locally: build once (`npm run build`; the specs run against `vite preview`), then run only the spec you changed, one worker: `npx playwright test <spec> --project=chromium --workers=1`. Don't run the whole suite on a laptop; CI does.
- A failed browser test in CI keeps a light trace of each red attempt (in the `e2e-*` artifact): actions, call logs, console; no network or page recording. When that does not settle the cause, run that one test by itself with the full recording: `npx playwright test <spec> -g "<test name>" --project=chromium --trace on`.
- CI (`e2e` job, web PRs only) runs the `ui-next-*` specs on three Chromium shards plus one WebKit shard (the iPhone Safari engine, phone specs), and a `legacy` suite (every other spec, flag off) on two shards. **`e2e-ok` is the required check**; it is green when the matrix passed or was skipped (a PR that touches no web code).
- A flaky or blocked spec goes in [`web/e2e/QUARANTINE.md`](web/e2e/QUARANTINE.md) (at most 3, each with an owner and a date) and is marked `test.fixme` with a comment pointing at that file. A test enforces the cap and the reference.

## Code style

- Go: `gofmt` + `go vet`. Standard library first; minimal third-party deps.
- TypeScript: `prettier` + strict mode. Tailwind for styling. No CSS-in-JS.
- Commit messages: conventional-ish. `feat:`, `fix:`, `docs:`, `chore:`, `refactor:`.

## Scope

**In scope:**
- Rivian data ingestion, analytics, dashboards
- Home-energy integrations
- AI coach prompts/adapters
- Overland / trip-journal features
- Self-hosted deployment tooling

**Out of scope:**
- Social features (leaderboards, friend lists)
- Third-party telemetry / analytics on Rivolt itself
- Anything that sends user data off-device without explicit consent

## Security

If you find a security issue, please email the maintainer privately instead of opening a public issue. See [`SECURITY.md`](SECURITY.md).

## Legal

By submitting a PR you agree to license your contribution under the MIT License (for core) or the then-current commercial license (for premium plugins, clearly marked).

"Rivian" is a trademark of Rivian Automotive, Inc. Rivolt is unaffiliated.
