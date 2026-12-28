//go:build integration

package launchnotice

import (
	"context"
	"io"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/db"
	"github.com/apohor/rivolt/internal/entitlements"
	"github.com/apohor/rivolt/internal/testpg"
)

// The free-year notice with the hosted settings and the real dates: nothing is sent today or on any day until 45 days before the free year ends,
// then each account gets one, once, and only an account whose grant is its free year.
func TestFreeYearNoticeAgainstPostgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	pool, err := db.Open(ctx, testpg.DSN(ctx, t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	policy, err := entitlements.ParsePolicy("2026-12-16T06:00:00Z", "", "", "")
	if err != nil {
		t.Fatal(err)
	}
	S, end := policy.From, entitlements.DefaultFreeYearEnd
	account := func(name string, created time.Time, verified bool, rows ...entitlements.Row) uuid.UUID {
		t.Helper()
		id, err := db.EnsureUser(ctx, pool, "fy-"+name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := pool.ExecContext(ctx, `UPDATE users SET email = $2, email_verified = $3, created_at = $4 WHERE id = $1`, id, name+"@example.test", verified, created); err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			if _, err := pool.ExecContext(ctx, `INSERT INTO entitlements (user_id, source, status, current_period_end, cancel_at_period_end) VALUES ($1, $2, $3, $4, $5)`, id, r.Source, r.Status, r.PeriodEnd, r.CancelAtPeriodEnd); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
		}
		return id
	}
	row := func(source, status string, e time.Time) entitlements.Row {
		return entitlements.Row{Source: source, Status: status, PeriodEnd: &e}
	}
	year := row("grant", "active", end)
	older, newer := S.Add(-time.Hour), S.Add(time.Hour)
	stopping := row("stripe", "active", end)
	stopping.CancelAtPeriodEnd = true
	paidPast := row("apple", "active", end.AddDate(0, 3, 0)) // a yearly plan with auto-renew off, paid past the free year
	paidPast.CancelAtPeriodEnd = true
	plain := account("plain", older, true, year)
	unverified := account("unverified", older, false, year)
	account("subscribed", older, true, year, row("stripe", "active", end)) // bought in the free year: Stripe's trial ends with it
	account("stopping", older, true, year, stopping)
	account("paidpast", older, true, year, paidPast)
	account("monthly", older, true, year, row("apple", "active", end.Add(-20*24*time.Hour)))
	account("lapsed", older, true, year, row("apple", "active", end.Add(-90*24*time.Hour)))
	founding := row("founding", "active", end)
	account("foundingpaid", older, true, founding, paidPast)
	account("foundingmonthly", older, true, founding, row("stripe", "active", end.Add(-20*24*time.Hour)))
	account("revoked", older, true, row("grant", "ended", end))
	account("creator", older, true, row("grant", "active", end.Add(-time.Second)))
	account("newcreator", newer, true, year)
	account("norow", older, true)

	m := &recMail{}
	var now time.Time
	job := &DatedJob{Store: PGDated{DB: pool, Policy: policy}, Mailer: m, Now: func() time.Time { return now }, Logger: slog.New(slog.NewTextHandler(io.Discard, nil))}
	run := func(at time.Time) DatedStats {
		t.Helper()
		now = at
		st, err := job.RunOnce(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return st
	}
	notices := func() (n int) {
		if err := pool.QueryRowContext(ctx, `SELECT count(*) FROM account_notices`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// Today, and every day until the window opens.
	opens := end.Add(-SendFrom)
	for at := time.Date(2026, 12, 28, 0, 0, 0, 0, time.UTC); at.Before(opens); at = at.Add(24 * time.Hour) {
		if st := run(at); st != (DatedStats{}) {
			t.Fatalf("%s: %+v, want nothing", at.Format("2006-01-02"), st)
		}
	}
	run(opens.Add(-time.Second))
	if len(m.msgs) != 0 || notices() != 0 {
		t.Fatalf("before the window: %d emails, %d notices; want none", len(m.msgs), notices())
	}

	// The window opens 45 days before the end: well over the promised 30.
	run(opens)
	sent := map[string]string{}
	for _, msg := range m.msgs {
		sent[msg.To] = msg.Text
	}
	want := []string{"plain", "subscribed", "stopping", "paidpast", "monthly", "lapsed", "foundingpaid", "foundingmonthly"}
	for _, who := range want {
		if sent[who+"@example.test"] == "" {
			t.Errorf("no email to %s", who)
		}
	}
	if len(m.msgs) != len(want) {
		t.Fatalf("emails went to %v, want %v", keys(sent), want)
	}
	if notices() != len(want)+1 {
		t.Errorf("%d in-app notices, want %d (the unverified address gets one too)", notices(), len(want)+1)
	}
	for _, who := range []string{"paidpast", "foundingpaid"} {
		if text := sent[who+"@example.test"]; !strings.Contains(text, "is paid until March 28, 2028, so nothing changes for you on that day. It is set not to renew") || strings.Contains(text, "next charge") {
			t.Errorf("%s, paid past the free year:\n%s", who, text)
		}
	}
	for _, who := range []string{"monthly", "foundingmonthly"} {
		if text := sent[who+"@example.test"]; !strings.Contains(text, "Pro stays on and your next charge is on December 8, 2027") {
			t.Errorf("%s, a renewing monthly plan:\n%s", who, text)
		}
	}
	if !strings.Contains(sent["subscribed@example.test"], "nothing changes for you: Pro stays on and your next charge is on December 28, 2027") {
		t.Errorf("the subscriber is not told the subscription continues:\n%s", sent["subscribed@example.test"])
	}
	for _, who := range []string{"plain", "stopping", "lapsed"} {
		if !strings.Contains(sent[who+"@example.test"], "recording of your truck pauses until you subscribe") {
			t.Errorf("%s is not told recording pauses:\n%s", who, sent[who+"@example.test"])
		}
	}
	for _, id := range []uuid.UUID{plain, unverified} {
		var kind string
		if err := pool.QueryRowContext(ctx, `SELECT kind FROM account_notices WHERE user_id = $1`, id).Scan(&kind); err != nil || kind != KindFreeYearEnd {
			t.Errorf("notice kind %q (%v)", kind, err)
		}
	}

	// Once per account, whatever runs later; and the grant's end did not move.
	for _, at := range []time.Time{opens.Add(time.Hour), end.Add(-20 * 24 * time.Hour), end.Add(time.Hour)} {
		run(at)
	}
	var got time.Time
	if err := pool.QueryRowContext(ctx, `SELECT current_period_end FROM entitlements WHERE user_id = $1`, plain).Scan(&got); err != nil || !got.Equal(end) {
		t.Errorf("the free year moved to %v (%v)", got, err)
	}
	if len(m.msgs) != len(want) {
		t.Errorf("%d emails in all, want %d", len(m.msgs), len(want))
	}

	// A grant first seen inside the last 30 days (a late grant) is moved to give 30 days' notice, like a founding year.
	late := account("late", older, true, year)
	at := end.Add(-10 * 24 * time.Hour)
	if st := run(at); st.Late != 1 || st.Sent != 1 {
		t.Errorf("late: %+v", st)
	}
	if err := pool.QueryRowContext(ctx, `SELECT current_period_end FROM entitlements WHERE user_id = $1 AND source = 'grant'`, late).Scan(&got); err != nil || !got.Equal(at.Add(MinNotice)) {
		t.Errorf("the late free year ends %v (%v), want %v", got, err, at.Add(MinNotice))
	}

	// A subscriber first seen that late keeps the date: the charge is on it.
	lateSub := account("latesub", older, true, year, row("stripe", "active", end))
	if st := run(at); st.Late != 0 || st.Sent != 1 {
		t.Errorf("late subscriber: %+v", st)
	}
	if err := pool.QueryRowContext(ctx, `SELECT current_period_end FROM entitlements WHERE user_id = $1 AND source = 'grant'`, lateSub).Scan(&got); err != nil || !got.Equal(end) {
		t.Errorf("the late subscriber's free year ends %v (%v), want %v", got, err, end)
	}
	if text := m.msgs[len(m.msgs)-1].Text; !strings.Contains(text, "ends on December 28, 2027.") || !strings.Contains(text, "next charge is on December 28, 2027") || strings.Contains(text, "We moved") {
		t.Errorf("late subscriber:\n%s", text)
	}

	// With the model off no grant is a free year.
	account("off", older, true, year)
	job.Store = PGDated{DB: pool}
	if st := run(opens.Add(time.Hour)); st != (DatedStats{}) {
		t.Errorf("model off: %+v", st)
	}
}

func keys(m map[string]string) (out []string) {
	for k := range m {
		out = append(out, k)
	}
	return out
}
