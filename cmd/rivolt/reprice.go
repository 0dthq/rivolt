package main

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// runReprice re-prices DC fast charges the recorder stored at the
// user's home rate before migration 0040 — the only legacy rows it
// touches. Other legacy rows keep cost_source NULL and the ledger
// derives their source at read time (an old row can't distinguish a
// Rivian bill from a user edit or an older home rate, so nothing is
// stamped on a guess).
//
// A row qualifies when its cost is at the current home rate (or unset),
// it was a real DC fast charge (rivian.IsDCFCSession: peak AND effective
// power, so glitched home-L2 peaks don't count), and the nearest NREL
// DCFC station's network has a rate the user saved. No station, or no
// saved rate → left alone, and the skip reason says which.
//
// Dry run by default: prints each change (date, energy, power, old →
// new cost, network; never locations) and per-user totals. --apply
// writes them in one transaction, keeping the old cost and rate in
// legacy_cost / legacy_price_per_kwh (undo: migration 0040's comment),
// and refuses to run without the chargers archive.
//
// --ids FILE limits it to an audited list of charge ids (one per line,
// as repair-phantom-charges reads them): the dry run accounts for every
// id, and --apply refuses unless every one of them would be re-priced.
// --apply needs --backup FILE: each row as it was (to_jsonb), written
// 0600 and fsynced before the update transaction starts.
//
// --detect classifies with DC fast charge network detection (the
// recorder's, contract dcfc-auto-network v1) instead of the nearest
// station: the user's own verified charge at the site, then every
// station within 250 m. It writes network_state / network_confidence /
// network_evidence too (migration 0051 required), so co-located sites
// land as needs_confirmation for the user to settle. --min-confidence
// keeps only rows detected at least that sure (0.85 = estimates only).
// A row nothing matched is skipped. Undo as 0040's comment, plus
// network_state, network_confidence and network_evidence = NULL.
//
// --estimate (off by default; needs --detect and --ids) also prices a listed
// row that has no price and whose user has no saved rate for its network, at
// the typical public price the live recorder would use: same report window,
// same USD-only check, stored as cost_source observed_estimate with its
// report month and link. The user's own rate wins, a row with a Rivian
// receipt is left alone, and so is a row whose network still needs the
// user's confirmation. The re-price line, and so the digest, says which rows
// are typical prices.
//
// --estimate-older LABEL (needs --estimate) also gives a typical price to a listed charge from before the price report, which --estimate
// and the live recorder leave alone. It is for one account that asked for it: LABEL is that account's label in this command's output
// ("user-" and 8 characters), and the run stops unless it matches exactly one account and every listed charge it reads is theirs. Such a
// line ends in "(charge is older)".
//
// Nothing it prints names a user: each row carries the first 8 characters of its user id, so the output (and a Job's log in Loki) holds
// charge ids, counts and networks only. --apply needs --expect-sha HEX, which aborts, before anything is written, unless the sha256 of the sorted re-price lines
// (printed as "re-price digest") is HEX: the approver reads the digest off a dry run of the same --ids and passes it to the apply. The same
// value is what the operator audit row records for the run.
//
// --restore-csv FILE undoes an apply from that backup (exact: price
// columns, currency, source, network, legacy_*, the verify state, the
// typical price's month and link; updated_at moves on, as for any write).
func runReprice(args []string) int {
	fs := flag.NewFlagSet("reprice", flag.ContinueOnError)
	apply := fs.Bool("apply", false, "write the changes (default: dry run)")
	user := fs.String("user", "", "only this username")
	idsPath := fs.String("ids", "", "only the charge ids in this file (one per line)")
	backupPath := fs.String("backup", "", "with --apply: CSV of each row before the update (required)")
	detect := fs.Bool("detect", false, "classify with network detection and write the verify state (needs migration 0051)")
	minConf := fs.Float64("min-confidence", 0, "with --detect: only rows detected at least this confident (0.85 = estimates only)")
	estimate := fs.Bool("estimate", false, "with --detect and --ids: price a row its user has no rate for at the typical public price (observed_estimate)")
	older := fs.String("estimate-older", "", "with --estimate: also price charges from before the price report, for the one account with this label (user-xxxxxxxx)")
	expectSHA := fs.String("expect-sha", "", "abort unless the sha256 of the sorted re-price lines equals this (the approved dry run's \"re-price digest\")")
	restorePath := fs.String("restore-csv", "", "undo: put back every row in this --backup CSV exactly as it was")
	if err := fs.Parse(args); err != nil {
		return 2
	}
	if *restorePath != "" {
		return runRepriceRestore(*restorePath, *apply)
	}
	if *estimate && (*idsPath == "" || !*detect) {
		fmt.Fprintln(os.Stderr, "reprice: --estimate needs --ids FILE and --detect")
		return 2
	}
	olderSet := false
	fs.Visit(func(f *flag.Flag) { olderSet = olderSet || f.Name == "estimate-older" })
	if olderSet && (!*estimate || !repriceLabelRE.MatchString(*older)) {
		fmt.Fprintln(os.Stderr, "reprice: --estimate-older needs --estimate and the account's label (user- and 8 hex characters)")
		return 2
	}
	*expectSHA = strings.ToLower(strings.TrimSpace(*expectSHA))
	if *apply && *expectSHA == "" {
		fmt.Fprintln(os.Stderr, "reprice: --apply needs --expect-sha (the \"re-price digest\" of the approved dry run)")
		return 2
	}
	if *apply && *backupPath == "" {
		fmt.Fprintln(os.Stderr, "reprice: --apply needs --backup FILE")
		return 2
	}
	var wantIDs []uuid.UUID
	if *idsPath != "" {
		var err error
		if wantIDs, err = parseIDFile(*idsPath); err != nil {
			fmt.Fprintln(os.Stderr, "reprice: --ids:", err)
			return 2
		}
		if len(wantIDs) == 0 {
			fmt.Fprintln(os.Stderr, "reprice: --ids: no ids in", *idsPath)
			return 2
		}
	}
	idStrs := make([]string, len(wantIDs))
	for i, id := range wantIDs {
		idStrs[i] = id.String()
	}
	idArr := "{" + strings.Join(idStrs, ",") + "}"
	ctx := context.Background()
	pool, err := openRepair(ctx, "reprice", *apply, *expectSHA)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: postgres:", err)
		return 1
	}
	defer pool.Close()
	if err := db.RequireTables(ctx, pool, "charges", "users"); err != nil {
		fmt.Fprintln(os.Stderr, "reprice:", err)
		return 1
	}
	if *detect {
		var n int
		if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM information_schema.columns
			WHERE table_name = 'charges' AND column_name IN ('network_state', 'network_confidence', 'network_evidence')`).Scan(&n); err != nil || n != 3 {
			fmt.Fprintln(os.Stderr, "reprice: --detect needs migration 0051 (charges.network_state); this database doesn't have it")
			return 1
		}
	}

	if *estimate {
		var n int
		if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM information_schema.columns
			WHERE table_name = 'charges' AND column_name IN ('estimate_month', 'estimate_url', 'receipt_cost', 'receipt_txn_id')`).Scan(&n); err != nil || n != 4 {
			fmt.Fprintln(os.Stderr, "reprice: --estimate needs migrations 0055 and 0075 (charges.receipt_cost, estimate_month); this database doesn't have them")
			return 1
		}
	}

	if olderSet {
		var n int
		if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM users WHERE left(id::text, 8) = $1`, strings.TrimPrefix(*older, "user-")).Scan(&n); err != nil {
			fmt.Fprintln(os.Stderr, "reprice: --estimate-older:", err)
			return 1
		}
		if n != 1 {
			fmt.Fprintf(os.Stderr, "reprice: --estimate-older: the label must match exactly one account, it matches %d; nothing priced\n", n)
			return 1
		}
	}

	var archive *chargers.Archive
	if base := strings.TrimSpace(os.Getenv("RIVOLT_TILES_BASE_URL")); base != "" {
		archive = chargers.New(strings.TrimRight(base, "/") + "/chargers.pmtiles")
		lctx, cancel := context.WithTimeout(ctx, 60*time.Second)
		err := archive.Reload(lctx)
		cancel()
		if err != nil {
			fmt.Fprintln(os.Stderr, "reprice: chargers archive:", err)
			archive = nil
		}
	}
	if archive == nil {
		if *apply {
			fmt.Fprintln(os.Stderr, "reprice: refusing --apply without the chargers archive (RIVOLT_TILES_BASE_URL)")
			return 1
		}
		fmt.Fprintln(os.Stderr, "reprice: no chargers archive; no station can match, so nothing will be re-priced")
	}

	rows, err := pool.QueryContext(ctx, `
		SELECT c.id, c.user_id, u.username, c.started_at, c.ended_at,
		       COALESCE(c.energy_added_kwh,0), COALESCE(c.max_power_kw,0),
		       COALESCE(c.active_seconds,0)::float8,
		       COALESCE(c.lat,0), COALESCE(c.lon,0),
		       COALESCE(c.cost,0)::float8, COALESCE(c.price_per_kwh,0)::float8,
		       COALESCE((to_jsonb(c)->>'rivian_charger')::boolean, false),
		       COALESCE(to_jsonb(c)->>'receipt_cost', to_jsonb(c)->>'receipt_txn_id') IS NOT NULL
		FROM charges c JOIN users u ON u.id = c.user_id
		WHERE c.cost_source IS NULL AND COALESCE(c.max_power_kw,0) >= $2
		  AND ($1 = '' OR lower(u.username) = lower($1))
		  AND (cardinality($3::uuid[]) = 0 OR c.id = ANY($3::uuid[]))
		ORDER BY u.username, c.started_at`, *user, rivian.DCFCMinKW, idArr)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: query:", err)
		return 1
	}
	var changes []repriceChange
	skipped := map[string]int{}
	// With --ids, every id is accounted for: re-priced, skipped (why),
	// or not selected at all (absent, already sourced, below DCFC kW).
	outcome := map[string]string{}
	skip := func(id, reason string) {
		skipped[reason]++
		outcome[id] = "skipped: " + reason
	}
	sf := settings.NewFactory(pool)
	pricers := map[uuid.UUID]rivian.DCFCPriceLookup{}
	detectors := map[uuid.UUID]rivian.DCFCDetector{}
	estimators := map[uuid.UUID]rivian.DCFCEstimator{}
	cf := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool))
	always := func() bool { return true }
	homeRates := map[uuid.UUID]float64{}
	// A failed read of a user's rates or earlier charges must stop the run:
	// it would pass for "no saved rate" or a different network.
	var readErr error
	onErr := func(err error) {
		if readErr == nil {
			readErr = err
		}
	}
	for rows.Next() {
		var (
			c             repriceChange
			uid           uuid.UUID
			ended         time.Time
			active        float64
			lat, lon, ppk float64
			ranCharger    bool
			hasReceipt    bool
		)
		if err := rows.Scan(&c.id, &uid, &c.user, &c.at, &ended, &c.kwh, &c.kw, &active, &lat, &lon, &c.oldCost, &ppk, &ranCharger, &hasReceipt); err != nil {
			fmt.Fprintln(os.Stderr, "reprice: scan:", err)
			return 1
		}
		if _, ok := pricers[uid]; !ok {
			ss := sf.For(uid)
			if ss == nil {
				fmt.Fprintf(os.Stderr, "reprice: %s: the user's settings can't be opened\n", c.id)
				return 1
			}
			cfg, err := settings.GetChargingConfig(ctx, ss)
			if err != nil {
				fmt.Fprintf(os.Stderr, "reprice: %s: the user's settings can't be read: %v\n", c.id, err)
				return 1
			}
			homeRates[uid] = cfg.HomePricePerKWh
			pricers[uid] = newDCFCPricer(archive, ss, onErr)
			detectors[uid] = newDCFCDetector(archive, ss, cf.For(uid), always, onErr)
			estimators[uid] = newDCFCEstimator(archive, ss, onErr)
			if olderSet {
				estimators[uid] = repriceOlder(estimators[uid], repriceNow())
			}
		}
		c.uid = uid.String()
		if olderSet && c.who() != *older {
			fmt.Fprintf(os.Stderr, "reprice: %s is not a charge of the account --estimate-older names; nothing priced\n", c.id)
			return 1
		}
		home := homeRates[uid]
		if !(c.oldCost == 0 || (home > 0 && math.Abs(ppk-home) < 0.0005)) {
			skip(c.id, "priced other than home rate")
			continue
		}
		if !rivian.IsDCFCSession(c.kw, c.kwh, active, ended.Sub(c.at)) {
			skip(c.id, "peak glitch (effective power below DCFC)")
			continue
		}
		var (
			rate    float64
			network string
		)
		if *detect {
			v, _ := detectors[uid](lat, lon, ranCharger, c.kw)
			if readErr != nil {
				fmt.Fprintf(os.Stderr, "reprice: %s: %v\n", c.id, readErr)
				return 1
			}
			var typical rivian.DCFCEstimate
			if !v.Priced && *estimate {
				var reason string
				typical, reason = repriceTypical(v, c.oldCost, hasReceipt, lat, lon, c.at, estimators[uid])
				if readErr != nil {
					fmt.Fprintf(os.Stderr, "reprice: %s: %v\n", c.id, readErr)
					return 1
				}
				if reason != "" {
					skip(c.id, reason)
					continue
				}
			}
			if !v.Priced && typical.Rate <= 0 {
				skip(c.id, repriceNoRateReason(repriceVerdictNetwork(v), "no network detected (left for the user)"))
				continue
			}
			if v.Confidence < *minConf {
				skip(c.id, fmt.Sprintf("detected below --min-confidence (%s)", v.State))
				continue
			}
			rate, network = v.Rate, v.Network
			if !v.Priced {
				rate, network = typical.Rate, typical.Network
				c.estMonth, c.estURL = charges.CleanEstimate(typical.Month, typical.URL)
				if c.estMonth == "" || c.estURL == "" {
					fmt.Fprintf(os.Stderr, "reprice: %s: the typical price has no valid report month and link\n", c.id)
					return 1
				}
			}
			c.state, c.conf, c.evidence = v.State, v.Confidence, v.Evidence
		} else {
			r, _, n, ok := pricers[uid](lat, lon)
			if readErr != nil {
				fmt.Fprintf(os.Stderr, "reprice: %s: %v\n", c.id, readErr)
				return 1
			}
			if !ok {
				skip(c.id, repriceNoRateReason(n, "no DCFC station within range"))
				continue
			}
			rate, network = r, n
		}
		c.oldRate, c.rate, c.newCost, c.network = ppk, rate, rate*c.kwh, network
		changes = append(changes, c)
		outcome[c.id] = "re-price"
	}
	if err := rows.Err(); err != nil {
		fmt.Fprintln(os.Stderr, "reprice: rows:", err)
		return 1
	}
	_ = rows.Close()

	totals := map[string][2]float64{}
	lines := make([]string, 0, len(changes))
	for _, c := range changes {
		who := c.who()
		t := totals[who]
		t[0] += c.oldCost
		t[1] += c.newCost
		totals[who] = t
		lines = append(lines, c.line())
	}
	sort.Strings(lines) // the order the digest covers
	for _, l := range lines {
		fmt.Println(l)
	}
	digest := repriceDigest(lines)
	unpriced := repriceUnaccounted(idStrs, outcome)
	for _, line := range unpriced {
		fmt.Println(line)
	}
	missing := len(unpriced)
	fmt.Printf("\n%d DC fast charges to re-price\n", len(changes))
	reasons := make([]string, 0, len(skipped))
	for reason := range skipped {
		reasons = append(reasons, reason)
	}
	sort.Strings(reasons)
	for _, reason := range reasons {
		fmt.Printf("  skipped %d: %s\n", skipped[reason], reason)
	}
	whos := make([]string, 0, len(totals))
	for u := range totals {
		whos = append(whos, u)
	}
	sort.Strings(whos)
	for _, u := range whos {
		t := totals[u]
		fmt.Printf("  %s: $%.2f → $%.2f (%+.2f)\n", u, t[0], t[1], t[1]-t[0])
	}
	fmt.Printf("re-price digest: %s (%d rows)\n", digest, len(changes))
	if *expectSHA != "" && *expectSHA != digest {
		fmt.Fprintf(os.Stderr, "reprice: --expect-sha does not match this run's re-price digest %s; nothing written\n", digest)
		return 1
	}
	if !*apply {
		fmt.Println("\ndry run: nothing written (pass --apply to write)")
		return 0
	}
	if missing > 0 {
		fmt.Fprintf(os.Stderr, "reprice: refusing --apply: %d of the %d listed ids would not be re-priced (see above)\n", missing, len(idStrs))
		return 1
	}
	if len(changes) == 0 {
		fmt.Println("nothing to apply")
		return 0
	}
	if err := writeRepriceBackup(ctx, pool, *backupPath, changes); err != nil {
		fmt.Fprintln(os.Stderr, "reprice: backup:", err)
		return 1
	}
	fmt.Printf("backup: %d rows written to %s\n", len(changes), *backupPath)
	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: begin:", err)
		return 1
	}
	defer func() { _ = tx.Rollback() }()
	for _, c := range changes {
		res, err := tx.ExecContext(ctx, `
			UPDATE charges SET
			       -- 0, not NULL, for a row that had no price: the undo
			       -- selects on legacy_cost IS NOT NULL.
			       legacy_cost = COALESCE(cost, 0), legacy_price_per_kwh = COALESCE(price_per_kwh, 0),
			       cost = $2, price_per_kwh = $3, currency = 'USD',
			       cost_source = $4, network = NULLIF($5, ''), updated_at = NOW()
			WHERE id = $1 AND cost_source IS NULL`,
			c.id, c.newCost, c.rate, c.source(), c.network)
		if err != nil {
			fmt.Fprintln(os.Stderr, "reprice: update:", err)
			return 1
		}
		// The guard (cost_source IS NULL) skips a row that changed since
		// the dry run; that must abort, not count as applied.
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			fmt.Fprintf(os.Stderr, "reprice: %s changed since the dry run (updated %d rows); nothing applied\n", c.id, n)
			return 1
		}
		if c.estMonth != "" {
			if _, err := tx.ExecContext(ctx, `UPDATE charges SET estimate_month = $2, estimate_url = $3 WHERE id = $1`,
				c.id, c.estMonth, c.estURL); err != nil {
				fmt.Fprintln(os.Stderr, "reprice: update estimate:", err)
				return 1
			}
		}
		if c.state != "" {
			if _, err := tx.ExecContext(ctx, `
				UPDATE charges SET network_state = $2, network_confidence = $3, network_evidence = $4::jsonb
				WHERE id = $1`, c.id, c.state, c.conf, string(c.evidence)); err != nil {
				fmt.Fprintln(os.Stderr, "reprice: update state:", err)
				return 1
			}
		}
	}
	if err := tx.Commit(); err != nil {
		fmt.Fprintln(os.Stderr, "reprice: commit:", err)
		return 1
	}
	fmt.Printf("applied %d updates (old values kept in legacy_cost / legacy_price_per_kwh)\n", len(changes))
	return 0
}

// repriceChange is one row reprice would re-price.
type repriceChange struct {
	id                        string
	user                      string
	at                        time.Time
	kwh, kw, oldCost, newCost float64
	oldRate, rate             float64
	network                   string
	uid                       string
	// --detect only: the verify state written with the price.
	state    string
	conf     float64
	evidence []byte
	// --estimate only: the report a typical price came from.
	estMonth, estURL string
}

// source is the cost_source the row is written with.
func (c repriceChange) source() string {
	if c.estMonth != "" {
		return rivian.CostSourceObservedEstimate
	}
	return rivian.CostSourceNetworkEstimate
}

// repriceTypical is --estimate's price for a row whose user has no rate for
// the detected network, or the reason it gets none. It is stricter than the
// recorder: a network the user still has to confirm is never priced here.
func repriceTypical(v rivian.DCFCVerdict, oldCost float64, hasReceipt bool, lat, lon float64, at time.Time, est rivian.DCFCEstimator) (rivian.DCFCEstimate, string) {
	switch {
	case v.Network == "" || v.Slug == "":
		return rivian.DCFCEstimate{}, "no network detected (left for the user)"
	case v.State != dcfcrates.StateEstimated:
		return rivian.DCFCEstimate{}, "the network needs the user's confirmation"
	case hasReceipt:
		return rivian.DCFCEstimate{}, "has a Rivian receipt"
	case oldCost != 0:
		return rivian.DCFCEstimate{}, "already has a price; a typical price only fills an empty one"
	}
	e, ok := est(v.Slug, lat, lon, at)
	if !ok || e.Rate <= 0 {
		return rivian.DCFCEstimate{}, "no saved rate, and no typical price for its network, date and currency"
	}
	return e, ""
}

// repriceNow is --estimate-older's clock (tests set it).
var repriceNow = time.Now

// repriceLabelRE is the form of repriceChange.who.
var repriceLabelRE = regexp.MustCompile(`^user-[0-9a-f]{8}$`)

// repriceOlder is --estimate-older: est, and for a session from before its network's report, est at the report's first day. A report too
// old to be shown at now prices nothing.
func repriceOlder(est rivian.DCFCEstimator, now time.Time) rivian.DCFCEstimator {
	return func(slug string, lat, lon float64, start time.Time) (rivian.DCFCEstimate, bool) {
		if o, ok := dcfcrates.ObservedFor(slug, now); ok {
			if m, err := time.Parse("2006-01", o.Month); err == nil && start.Before(m) {
				start = m
			}
		}
		return est(slug, lat, lon, start)
	}
}

// repriceNoRateReason says why a row got no rate: network is the one its
// charge was matched to ("" for none), none the reason when nothing matched.
// Only a built-in network is named: any other name is a station's or the
// user's own text.
func repriceNoRateReason(network, none string) string {
	if network == "" {
		return none
	}
	for _, n := range dcfcrates.Networks {
		if n.DisplayName == network {
			return "no saved rate for " + network
		}
	}
	return "network not recognised, and no saved rate matches it"
}

// repriceVerdictNetwork is the built-in name of the network a verdict
// matched. v.Network can be the user's own text (their earlier charge at
// the site), which must not reach the output.
func repriceVerdictNetwork(v rivian.DCFCVerdict) string {
	if v.Network == "" {
		return ""
	}
	if r, ok := dcfcrates.ResolveRateBySlug(v.Slug, nil); ok {
		return r.DisplayName
	}
	return dcfcrates.UnmatchedNetwork.DisplayName
}

// repriceUnaccounted lists, one line each, the --ids entries that won't
// be re-priced: skipped (with the reason) or never selected.
func repriceUnaccounted(ids []string, outcome map[string]string) []string {
	var out []string
	for _, id := range ids {
		switch o := outcome[id]; {
		case o == "":
			out = append(out, id+"  not selected (no such charge, already has a cost source, or below DCFC kW)")
		case o != "re-price":
			out = append(out, id+"  "+o)
		}
	}
	return out
}

// repriceBackupRow is one charge as it was before re-pricing.
type repriceBackupRow struct {
	ChargeID, UserID string
	Row              []byte // to_jsonb(charges.*)
}

// writeRepriceBackup saves each row about to be re-priced, as it is now,
// to a new 0600 CSV, fsynced before the caller opens the update
// transaction.
func writeRepriceBackup(ctx context.Context, pool *sql.DB, path string, changes []repriceChange) error {
	ids := make([]string, len(changes))
	for i, c := range changes {
		ids[i] = c.id
	}
	rows, err := pool.QueryContext(ctx,
		`SELECT c.id, c.user_id, to_jsonb(c.*) FROM charges c WHERE c.id = ANY($1::uuid[]) ORDER BY c.id`,
		"{"+strings.Join(ids, ",")+"}")
	if err != nil {
		return err
	}
	defer rows.Close()
	var backup []repriceBackupRow
	for rows.Next() {
		var r repriceBackupRow
		if err := rows.Scan(&r.ChargeID, &r.UserID, &r.Row); err != nil {
			return err
		}
		backup = append(backup, r)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(backup) != len(changes) {
		return fmt.Errorf("backed up %d rows, expected %d", len(backup), len(changes))
	}
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
	if err != nil {
		return err
	}
	if err := writeRepriceCSV(f, backup); err != nil {
		_ = f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		_ = f.Close()
		return err
	}
	return f.Close()
}

// writeRepriceCSV writes the backup rows under a header.
func writeRepriceCSV(w io.Writer, rows []repriceBackupRow) error {
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"charge_id", "user_id", "row_json"})
	for _, r := range rows {
		if err := cw.Write([]string{r.ChargeID, r.UserID, string(r.Row)}); err != nil {
			return err
		}
	}
	cw.Flush()
	return cw.Error()
}

// readRepriceCSV reads a --backup file.
func readRepriceCSV(r io.Reader) ([]repriceBackupRow, error) {
	recs, err := csv.NewReader(r).ReadAll()
	if err != nil {
		return nil, err
	}
	if len(recs) == 0 || strings.Join(recs[0], ",") != "charge_id,user_id,row_json" {
		return nil, fmt.Errorf("not a reprice backup (header %q)", recs)
	}
	out := make([]repriceBackupRow, 0, len(recs)-1)
	for i, r := range recs[1:] {
		if len(r) != 3 {
			return nil, fmt.Errorf("line %d: %d fields", i+2, len(r))
		}
		if _, err := uuid.Parse(r[0]); err != nil {
			return nil, fmt.Errorf("line %d: charge id %q", i+2, r[0])
		}
		if _, err := uuid.Parse(r[1]); err != nil {
			return nil, fmt.Errorf("line %d: user id %q", i+2, r[1])
		}
		out = append(out, repriceBackupRow{ChargeID: r[0], UserID: r[1], Row: []byte(r[2])})
	}
	return out, nil
}

// repriceStillApplied is true for a charge c still as an apply left it, o
// being its backup. Everything the user does to the price since clears
// legacy_cost, their saved rate applied to past sessions included (that row
// is a network_estimate again); confirming the network sets the state.
const repriceStillApplied = `(c.cost_source IN ('network_estimate', 'observed_estimate')
	AND c.legacy_cost IS NOT NULL
	AND (c.network_state IS DISTINCT FROM 'confirmed' OR o.network_state IS NOT DISTINCT FROM 'confirmed'))`

// runRepriceRestore puts every backed-up row's pricing back exactly as
// it was, from its row_json, in one transaction. A row that is no
// longer re-priced (the user edited it since, or it was already
// restored) aborts the whole run: nothing is overwritten silently.
func runRepriceRestore(path string, apply bool) int {
	f, err := os.Open(path)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: restore:", err)
		return 1
	}
	rows, err := readRepriceCSV(f)
	_ = f.Close()
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: restore:", err)
		return 1
	}
	if len(rows) == 0 {
		fmt.Fprintln(os.Stderr, "reprice: restore: no rows in", path)
		return 1
	}
	ctx := context.Background()
	pool, err := openRepair(ctx, "reprice", apply, "")
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: postgres:", err)
		return 1
	}
	defer pool.Close()
	if !apply {
		// Dry run: each row as it is now → as the backup has it.
		for _, r := range rows {
			var was struct {
				Cost       *float64 `json:"cost"`
				CostSource *string  `json:"cost_source"`
			}
			_ = json.Unmarshal(r.Row, &was)
			var nowCost sql.NullFloat64
			var nowSource sql.NullString
			var still bool
			err := pool.QueryRowContext(ctx, `SELECT c.cost::float8, c.cost_source, COALESCE(`+repriceStillApplied+`, false)
				FROM charges c, jsonb_populate_record(NULL::charges, $3::jsonb) o
				WHERE c.id = $1::uuid AND c.user_id = $2::uuid AND o.id = c.id`,
				r.ChargeID, r.UserID, string(r.Row)).Scan(&nowCost, &nowSource, &still)
			state := ""
			if err != nil {
				state = "  (not found)"
			} else if !still {
				state = "  (no longer re-priced: restore would refuse)"
			}
			fmt.Printf("%s  now $%.2f %s → $%s %s%s\n", r.ChargeID, nowCost.Float64, nowSource.String, fmtCost(was.Cost), deref(was.CostSource), state)
		}
		fmt.Printf("\ndry run: %d rows; pass --apply to restore\n", len(rows))
		return 0
	}
	tx, err := pool.BeginTx(ctx, nil)
	if err != nil {
		fmt.Fprintln(os.Stderr, "reprice: begin:", err)
		return 1
	}
	defer func() { _ = tx.Rollback() }()
	for _, r := range rows {
		res, err := tx.ExecContext(ctx, `
			UPDATE charges c SET
			       cost = o.cost, price_per_kwh = o.price_per_kwh, currency = o.currency,
			       cost_source = o.cost_source, network = o.network,
			       legacy_cost = o.legacy_cost, legacy_price_per_kwh = o.legacy_price_per_kwh,
			       network_state = o.network_state, network_confidence = o.network_confidence,
			       network_evidence = o.network_evidence,
			       estimate_month = o.estimate_month, estimate_url = o.estimate_url
			FROM jsonb_populate_record(NULL::charges, $3::jsonb) o
			WHERE c.id = $1::uuid AND c.user_id = $2::uuid AND o.id = c.id
			  AND `+repriceStillApplied, r.ChargeID, r.UserID, string(r.Row))
		if err != nil {
			fmt.Fprintln(os.Stderr, "reprice: restore:", err)
			return 1
		}
		if n, err := res.RowsAffected(); err != nil || n != 1 {
			fmt.Fprintf(os.Stderr, "reprice: restore: %s is no longer re-priced (edited since, or already restored); nothing restored\n", r.ChargeID)
			return 1
		}
	}
	if err := tx.Commit(); err != nil {
		fmt.Fprintln(os.Stderr, "reprice: restore: commit:", err)
		return 1
	}
	fmt.Printf("restored %d rows from %s\n", len(rows), path)
	return 0
}

func fmtCost(p *float64) string {
	if p == nil {
		return "-"
	}
	return fmt.Sprintf("%.2f", *p)
}

func deref(p *string) string {
	if p == nil {
		return "(none)"
	}
	return *p
}

// who is the label a row's user goes by in the output: the first 8 characters of the user id, never the username.
func (c repriceChange) who() string {
	if len(c.uid) >= 8 {
		return "user-" + c.uid[:8]
	}
	return "user-?"
}

// line is the one line a re-priced row prints (and the digest covers): charge id, start, user label, energy, peak power, old and new
// cost, the network and rate, the verify state under --detect, and the report month of a typical price.
func (c repriceChange) line() string {
	verdict := ""
	if c.state != "" {
		verdict = fmt.Sprintf("  [%s %.2f]", c.state, c.conf)
	}
	if c.estMonth != "" {
		verdict += "  typical price, " + c.estMonth + " report"
		if c.at.UTC().Format("2006-01") < c.estMonth { // --estimate-older only
			verdict += " (charge is older)"
		}
	}
	return fmt.Sprintf("%s  %s  %-14s %6.1f kWh  %5.0f kW  $%7.2f → $%7.2f  %s @ $%.3f/kWh%s",
		c.id, c.at.UTC().Format("2006-01-02 15:04"), c.who(), c.kwh, c.kw, c.oldCost, c.newCost, c.network, c.rate, verdict)
}

// repriceDigest is the sha256 of the lines in sorted order, joined by newlines: the same set of rows gives the same digest in any order.
func repriceDigest(lines []string) string {
	sorted := append([]string(nil), lines...)
	sort.Strings(sorted)
	sum := sha256.Sum256([]byte(strings.Join(sorted, "\n")))
	return hex.EncodeToString(sum[:])
}
