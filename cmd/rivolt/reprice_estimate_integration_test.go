//go:build integration

package main

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/settings"
	"github.com/apohor/rivolt/internal/testpg"
)

// reprice runs the command and returns its exit code and standard output.
func reprice(t *testing.T, args ...string) (int, string) {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	old := os.Stdout
	os.Stdout = w
	out := make(chan string)
	go func() { b, _ := io.ReadAll(r); out <- string(b) }()
	code := runReprice(args)
	os.Stdout = old
	_ = w.Close()
	return code, <-out
}

// reprice --estimate on a real database: which rows get a typical price,
// what is stored, and a restore that puts every column but updated_at (a trigger's) back.
func TestRepriceEstimate(t *testing.T) {
	fixRepriceClock(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	dsn := testpg.DSN(ctx, t)
	pool, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	url, lat, lon := serveOneStation(t, map[string]any{"@id": "nrel/1", "name": "Mall", "ev_network": "eVgo Network", "dcfc_count": 4})
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("RIVOLT_REPAIR_DATABASE_URL", "")
	t.Setenv("RIVOLT_TILES_BASE_URL", url)

	sf := settings.NewFactory(pool)
	user := func(name string) (uid, veh uuid.UUID) {
		uid, err := db.EnsureUser(ctx, pool, name)
		if err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id) VALUES ($1, $2) RETURNING id`, uid, "veh-"+name).Scan(&veh); err != nil {
			t.Fatal(err)
		}
		return uid, veh
	}
	in := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC) // inside the 2026-10 report's 12 months
	charge := func(uid, veh uuid.UUID, at time.Time, latOff float64) string {
		var id string
		if err := pool.QueryRowContext(ctx, `
			INSERT INTO charges (user_id, vehicle_id, external_id, started_at, ended_at, source, energy_added_kwh, max_power_kw, lat, lon)
			VALUES ($1, $2, $3, $4, $5, 'live', 50, 150, $6, $7) RETURNING id`,
			uid, veh, uuid.NewString(), at, at.Add(30*time.Minute), lat+latOff, lon).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	row := func(id string) (s string) {
		if err := pool.QueryRowContext(ctx, `SELECT (to_jsonb(c) - 'updated_at')::text FROM charges c WHERE id = $1`, id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	idFile := func(ids ...string) string {
		p := filepath.Join(t.TempDir(), "ids")
		if err := os.WriteFile(p, []byte(strings.Join(ids, "\n")+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		return p
	}

	plainU, plainV := user("no-rate")
	ratedU, ratedV := user("own-rate")
	euroU, euroV := user("euro")
	if err := settings.SetChargingNetworks(ctx, sf.For(ratedU), []settings.ChargingNetwork{{Name: "EVgo", Slug: "evgo", PricePerKWh: 0.41, Currency: "USD"}}); err != nil {
		t.Fatal(err)
	}
	if err := settings.SetChargingConfig(ctx, sf.For(euroU), settings.ChargingConfig{HomeCurrency: "EUR"}); err != nil {
		t.Fatal(err)
	}
	typical := charge(plainU, plainV, in, 0)
	own := charge(ratedU, ratedV, in, 0)
	old := charge(plainU, plainV, in.AddDate(0, -3, 0), 0) // before the report
	euro := charge(euroU, euroV, in, 0)
	receipt := charge(plainU, plainV, in.Add(24*time.Hour), 0)
	if _, err := pool.ExecContext(ctx, `UPDATE charges SET receipt_cost = 12 WHERE id = $1`, receipt); err != nil {
		t.Fatal(err)
	}
	noCost := charge(plainU, plainV, in.Add(30*time.Hour), 0) // its receipt has no amount
	if _, err := pool.ExecContext(ctx, `UPDATE charges SET receipt_txn_id = 'txn-1' WHERE id = $1`, noCost); err != nil {
		t.Fatal(err)
	}
	confirm := charge(plainU, plainV, in.Add(48*time.Hour), 0.0018) // about 200 m away
	far := charge(plainU, plainV, in.Add(72*time.Hour), 0.01)

	all := idFile(typical, own, old, euro, receipt, noCost, confirm, far)
	code, out := reprice(t, "--detect", "--ids", all)
	if code != 0 || !strings.Contains(out, typical+"  skipped: no saved rate for EVgo") {
		t.Fatalf("without --estimate: exit %d\n%s", code, out)
	}
	code, out = reprice(t, "--detect", "--estimate", "--ids", all)
	if code != 0 {
		t.Fatalf("dry run: exit %d\n%s", code, out)
	}
	const noTypical = "  skipped: no saved rate, and no typical price for its network, date and currency"
	for _, want := range []string{
		"EVgo @ $0.636/kWh  [estimated 0.90]  typical price, 2026-10 report",
		"EVgo @ $0.410/kWh  [estimated 0.90]\n",
		old + noTypical, euro + noTypical,
		receipt + "  skipped: has a Rivian receipt",
		noCost + "  skipped: has a Rivian receipt",
		confirm + "  skipped: the network needs the user's confirmation",
		far + "  skipped: no network detected (left for the user)",
		"2 DC fast charges to re-price",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("dry run lacks %q\n%s", want, out)
		}
	}

	// --estimate-older adds the charge from before the report, marked as such, and only for the account it names. The database refuses
	// writes on this connection, as in a dry-run Job, so the run is shown to need none.
	t.Setenv("RIVOLT_REPAIR_DATABASE_URL", dsn+"&default_transaction_read_only=on")
	label := "user-" + plainU.String()[:8]
	mine := idFile(typical, old, receipt, noCost, confirm, far)
	olderLine := regexp.MustCompile(old + `.* EVgo @ \$0\.636/kWh  \[estimated 0\.90\]  typical price, 2026-10 report \(charge is older\)\n`)
	code, out = reprice(t, "--detect", "--estimate", "--estimate-older", label, "--ids", mine)
	if code != 0 || !olderLine.MatchString(out) || !strings.Contains(out, "2 DC fast charges to re-price") || strings.Count(out, "(charge is older)") != 1 {
		t.Errorf("--estimate-older: exit %d\n%s", code, out)
	}
	if code, out = reprice(t, "--detect", "--estimate", "--estimate-older", label, "--ids", all); code != 1 || strings.Contains(out, "digest") {
		t.Errorf("--estimate-older with another account's charge listed: exit %d, want 1 and no digest\n%s", code, out)
	}
	ro, err := db.OpenNoMigrate(ctx, os.Getenv("RIVOLT_REPAIR_DATABASE_URL"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := ro.ExecContext(ctx, `UPDATE charges SET cost = 1 WHERE id = $1`, old); err == nil || !strings.Contains(err.Error(), "read-only") {
		t.Errorf("a write on the read-only connection: %v, want refused", err)
	}
	_ = ro.Close()
	t.Setenv("RIVOLT_REPAIR_DATABASE_URL", "")
	none := "user-00000000"
	if label == none {
		none = "user-00000001"
	}
	if code, out = reprice(t, "--detect", "--estimate", "--estimate-older", none, "--ids", mine); code != 1 || strings.Contains(out, "digest") {
		t.Errorf("a label no account has: exit %d, want 1 and no digest\n%s", code, out)
	}
	twin := plainU.String()[:8] + uuid.NewString()[8:]
	if _, err := pool.ExecContext(ctx, `INSERT INTO users (id, username) VALUES ($1, 'same-label')`, twin); err != nil {
		t.Fatal(err)
	}
	if code, out = reprice(t, "--detect", "--estimate", "--estimate-older", label, "--ids", mine); code != 1 || strings.Contains(out, "digest") {
		t.Errorf("a label two accounts share: exit %d, want 1 and no digest\n%s", code, out)
	}

	two := idFile(typical, own)
	before := map[string]string{typical: row(typical), own: row(own)}
	_, out = reprice(t, "--detect", "--estimate", "--ids", two)
	digest := regexp.MustCompile(`re-price digest: ([0-9a-f]{64})`).FindStringSubmatch(out)
	if digest == nil {
		t.Fatalf("no digest\n%s", out)
	}
	apply := func() (backup string) {
		t.Helper()
		backup = filepath.Join(t.TempDir(), "backup.csv")
		if code, out := reprice(t, "--detect", "--estimate", "--ids", two, "--apply", "--backup", backup, "--expect-sha", digest[1]); code != 0 {
			t.Fatalf("apply: exit %d\n%s", code, out)
		}
		return backup
	}
	backup := apply()
	for id, want := range map[string]string{
		typical: "31.80 0.636 USD observed_estimate EVgo 2026-10 https://dcfctracker.com/reports/evgo estimated",
		own:     "20.50 0.410 USD network_estimate EVgo - - estimated",
	} {
		var got string
		if err := pool.QueryRowContext(ctx, `
			SELECT concat_ws(' ', round(cost,2), round(price_per_kwh,3), currency, cost_source, network,
			       COALESCE(estimate_month,'-'), COALESCE(estimate_url,'-'), network_state)
			FROM charges WHERE id = $1`, id).Scan(&got); err != nil || got != want {
			t.Errorf("stored %q (%v), want %q", got, err, want)
		}
	}

	if code, out = reprice(t, "--restore-csv", backup); code != 0 || strings.Contains(out, "would refuse") {
		t.Errorf("restore dry run: exit %d\n%s", code, out)
	}
	if code, out = reprice(t, "--restore-csv", backup, "--apply"); code != 0 {
		t.Fatalf("restore: exit %d\n%s", code, out)
	}
	for id, was := range before {
		if now := row(id); now != was {
			t.Errorf("restore changed the row\nwas %s\nnow %s", was, now)
		}
	}

	// What the user did since the apply is never overwritten: their saved
	// rate applied to past sessions, or the network confirmed.
	backup = apply()
	store := charges.NewFactory(pool, db.NewVehicleResolverFactory(pool)).For(plainU)
	if _, n, err := store.ApplyNetworkRate(ctx, "evgo", "EVgo", "USD", 0.45, charges.RateChoice{}); err != nil || n < 1 {
		t.Fatalf("apply the user's rate: %d rows, %v", n, err)
	}
	refused := func(what string) {
		t.Helper()
		now := row(typical)
		if code, out := reprice(t, "--restore-csv", backup); code != 0 || !strings.Contains(out, "would refuse") {
			t.Errorf("%s: restore dry run: exit %d\n%s", what, code, out)
		}
		if code, _ := reprice(t, "--restore-csv", backup, "--apply"); code != 1 || row(typical) != now {
			t.Errorf("%s: restore: exit %d, want 1 and the row unchanged", what, code)
		}
	}
	refused("own rate applied")
	if _, err := pool.ExecContext(ctx, `UPDATE charges SET legacy_cost = 0, network_state = 'confirmed' WHERE id = $1`, typical); err != nil {
		t.Fatal(err)
	}
	refused("network confirmed")
}

// reprice --estimate-older: the approved digest is the older list's only, what an apply stores for a charge from before the report (its last
// second included), and a restore that puts every column but updated_at back. Every run is the repair role's, as in a prod Job: the apply and
// the restore each leave one closed operator action, and a dry run leaves none.
func TestRepriceOlderApplyAndRestore(t *testing.T) {
	fixRepriceClock(t)
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	dsn := testpg.DSN(ctx, t)
	pool, err := db.Open(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	url, lat, lon := serveOneStation(t, map[string]any{"@id": "nrel/1", "name": "Mall", "ev_network": "eVgo Network", "dcfc_count": 4})
	t.Setenv("DATABASE_URL", dsn)
	t.Setenv("RIVOLT_REPAIR_DATABASE_URL", repairRoleDSN(ctx, t, pool, dsn))
	t.Setenv("RIVOLT_REPAIR_REQUIRE_ROLE", "1")
	t.Setenv("RIVOLT_OPERATOR_ROLE", "lead")
	t.Setenv("RIVOLT_REPAIR_REASON", "test run")
	t.Setenv("RIVOLT_APPROVED_DIGEST", "")
	// actions lists the operator actions so far, oldest first, once the last run is closed as main's exitRepair does.
	actions := func(runErr error) (out []string) {
		if currentRepairRun != nil {
			if err := currentRepairRun.Done(runErr); err != nil {
				t.Errorf("close the operator action: %v", err)
			}
			currentRepairRun = nil
		}
		rows, err := pool.QueryContext(ctx, `SELECT concat_ws(' ', role_label, tool, reason, left(input_sha256, 8), rows_written, COALESCE(outcome, 'open'), ended_at IS NOT NULL)
			FROM operator_actions ORDER BY started_at`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		for rows.Next() {
			var a string
			if err := rows.Scan(&a); err != nil {
				t.Fatal(err)
			}
			out = append(out, a)
		}
		return out
	}
	t.Setenv("RIVOLT_TILES_BASE_URL", url)
	uid, err := db.EnsureUser(ctx, pool, "older")
	if err != nil {
		t.Fatal(err)
	}
	vehicle := func(name string) (id uuid.UUID) {
		if err := pool.QueryRowContext(ctx, `INSERT INTO vehicles (user_id, rivian_vehicle_id) VALUES ($1, $2) RETURNING id`, uid, name).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	one, other := vehicle("veh-older-1"), vehicle("veh-older-2") // two: one vehicle's charges can't overlap
	add := func(veh uuid.UUID, at time.Time) (id string) {
		if err := pool.QueryRowContext(ctx, `
			INSERT INTO charges (user_id, vehicle_id, external_id, started_at, ended_at, source, energy_added_kwh, max_power_kw, lat, lon)
			VALUES ($1, $2, $3, $4, $5, 'live', 50, 150, $6, $7) RETURNING id`,
			uid, veh, uuid.NewString(), at, at.Add(30*time.Minute), lat, lon).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	row := func(id string) (s string) {
		if err := pool.QueryRowContext(ctx, `SELECT (to_jsonb(c) - 'updated_at')::text FROM charges c WHERE id = $1`, id).Scan(&s); err != nil {
			t.Fatal(err)
		}
		return s
	}
	old := add(one, time.Date(2026, 7, 4, 12, 0, 0, 0, time.UTC))
	edge := add(one, time.Date(2026, 9, 30, 23, 59, 59, 0, time.UTC))
	in := add(other, time.Date(2026, 10, 1, 0, 0, 0, 0, time.UTC))
	ids := filepath.Join(t.TempDir(), "ids")
	if err := os.WriteFile(ids, []byte(old+"\n"+edge+"\n"+in+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	was := map[string]string{old: row(old), edge: row(edge), in: row(in)}
	label := "user-" + uid.String()[:8]
	base := []string{"--detect", "--estimate", "--ids", ids}
	olderArgs := append(append([]string{}, base...), "--estimate-older", label)
	code, out := reprice(t, olderArgs...)
	digest := regexp.MustCompile(`re-price digest: ([0-9a-f]{64})`).FindStringSubmatch(out)
	if code != 0 || digest == nil || strings.Count(out, "(charge is older)") != 2 {
		t.Fatalf("dry run: exit %d, want a digest and 2 older charges\n%s", code, out)
	}
	if a := actions(nil); len(a) != 0 {
		t.Errorf("a dry run left operator actions: %q", a)
	}
	backup := filepath.Join(t.TempDir(), "backup.csv")
	w := []string{"--apply", "--backup", backup, "--expect-sha", digest[1]}
	if code, out := reprice(t, append(append([]string{}, base...), "--expect-sha", digest[1])...); code != 1 {
		t.Errorf("a dry run without the flag against the older digest: exit %d, want 1\n%s", code, out)
	}
	if code, _ := reprice(t, append(append([]string{}, base...), w...)...); code != 1 {
		t.Errorf("apply without the flag against the older digest: exit %d, want 1", code)
	}
	for id, s := range was {
		if row(id) != s {
			t.Errorf("the refused apply changed a row:\n%s\n%s", s, row(id))
		}
	}
	refused := "lead reprice test run " + digest[1][:8] + " 0 failed t"
	if a := actions(errors.New("exit 1")); len(a) != 1 || a[0] != refused {
		t.Errorf("operator actions after the refused apply: %q, want %q", a, refused)
	}
	if code, out := reprice(t, append(append([]string{}, olderArgs...), w...)...); code != 0 {
		t.Fatalf("apply: %d\n%s", code, out)
	}
	applied := "lead reprice test run " + digest[1][:8] + " 9 ok t" // three writes a row: price, report, network state
	if a := actions(nil); len(a) != 2 || a[1] != applied {
		t.Errorf("operator actions after the apply: %q, want a second, %q", a, applied)
	}
	for _, id := range []string{old, edge, in} {
		var got string
		if err := pool.QueryRowContext(ctx, `SELECT concat_ws(' ', round(cost,2), round(price_per_kwh,3), currency, cost_source, network, estimate_month, estimate_url, network_state) FROM charges WHERE id=$1`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != "31.80 0.636 USD observed_estimate EVgo 2026-10 https://dcfctracker.com/reports/evgo estimated" {
			t.Errorf("stored %q", got)
		}
	}
	if code, out := reprice(t, "--restore-csv", backup); code != 0 || strings.Contains(out, "would refuse") {
		t.Errorf("restore dry: %d\n%s", code, out)
	}
	if a := actions(nil); len(a) != 2 {
		t.Errorf("a restore's dry run left an operator action: %q", a)
	}
	if code, _ := reprice(t, "--restore-csv", backup, "--apply"); code != 1 {
		t.Errorf("a restore with no approved digest: exit %d, want 1", code)
	}
	t.Setenv("RIVOLT_APPROVED_DIGEST", digest[1])
	if code, out := reprice(t, "--restore-csv", backup, "--apply"); code != 0 {
		t.Errorf("restore: %d\n%s", code, out)
	}
	restored := "lead reprice test run " + digest[1][:8] + " 3 ok t"
	if a := actions(nil); len(a) != 3 || a[2] != restored {
		t.Errorf("operator actions after the restore: %q, want a third, %q", a, restored)
	}
	for id, s := range was {
		if row(id) != s {
			t.Errorf("not restored:\n%s\n%s", s, row(id))
		}
	}
}

// repairRoleDSN is dsn for the repair role, created and granted as the infra and the server do.
func repairRoleDSN(ctx context.Context, t *testing.T, owner *sql.DB, dsn string) string {
	t.Helper()
	const pw = "repair-test-pw"
	var have bool // roles are cluster-wide: another test may have made it
	if err := owner.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)`, db.RepairRole).Scan(&have); err != nil {
		t.Fatal(err)
	}
	verb := "CREATE"
	if have {
		verb = "ALTER"
	}
	if _, err := owner.ExecContext(ctx, verb+` ROLE `+db.RepairRole+` LOGIN BYPASSRLS PASSWORD '`+pw+`'`); err != nil {
		t.Fatal(err)
	}
	if ok, err := db.GrantRepair(ctx, owner); err != nil || !ok {
		t.Fatalf("repair role grants: ok=%v err=%v", ok, err)
	}
	u, err := url.Parse(dsn)
	if err != nil {
		t.Fatal(err)
	}
	u.User = url.UserPassword(db.RepairRole, pw)
	return u.String()
}

// fixRepriceClock keeps the 2026-10 price report current: on the real clock it
// expires after 12 months and --estimate-older then prices nothing.
func fixRepriceClock(t *testing.T) {
	t.Helper()
	real := repriceNow
	repriceNow = func() time.Time { return time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC) }
	t.Cleanup(func() { repriceNow = real })
}
