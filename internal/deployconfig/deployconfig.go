// Package deployconfig records which RIVOLT_* settings each server process
// started with, so the admin site's Deploy config page shows what every site
// actually runs instead of what the admin pod runs. The values themselves live
// in Git (Helm values in rivolt-infra); this is a read-only view of them.
//
// Only names on the Shown list are recorded with their value. Every other
// RIVOLT_* setting is recorded as set, with no value and no length, so a
// secret never reaches the database: a new setting is hidden until someone
// adds it to Shown on purpose.
package deployconfig

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// Keep is how long a report stays: pods restart under new names, and a week
// covers the last release on every site.
const Keep = 30 * 24 * time.Hour

// MaxValue bounds a shown value.
const MaxValue = 200

// Shown lists the settings whose values are recorded: switches, sizes and
// public addresses. Never a key, secret, token, password, DSN or private
// address (TestShownHoldsNoSecrets checks the names).
var Shown = map[string]bool{
	"RIVOLT_SITE": true, "RIVOLT_ROLE": true, "RIVOLT_ADMIN_ONLY": true, "RIVOLT_DEMO": true, "RIVOLT_DEMO_ONLY": true,
	"RIVOLT_LOG_LEVEL": true, "RIVOLT_LOG_FORMAT": true,
	"RIVOLT_DB_MAX_CONNS": true, "RIVOLT_REQUEST_DB_MAX_CONNS": true, "RIVOLT_REDIS_POOL_SIZE": true, "RIVOLT_MEMORY_LIMIT_BYTES": true,
	"RIVOLT_MIGRATE_ON_START": true, "RIVOLT_REPLICA_DIVISOR": true,
	"RIVOLT_PUBLIC_BASE_URL": true, "RIVOLT_BASE_URL": true, "RIVOLT_APP_URL": true,
	"RIVOLT_OTEL_ENABLED": true, "RIVOLT_OTEL_SAMPLE_RATIO": true, "RIVOLT_OTEL_SERVICE_NAME": true,
	"RIVOLT_OIDC_PROVIDERS": true, "RIVOLT_SECURE_COOKIE": true, "RIVOLT_SIGNUP_DISABLED": true,
	"RIVOLT_ADMIN_DISABLED": true, "RIVOLT_IMPERSONATION_DISABLED": true,
	"RIVOLT_BILLING": true, "RIVOLT_BILLING_IOS": true, "RIVOLT_APPLE_IAP_ENV": true, "RIVOLT_IOS_MIN_BUILD": true,
	"RIVOLT_FREE_HISTORY_MONTHS": true, "RIVOLT_SAMPLE_RETENTION_MONTHS": true, "RIVOLT_SAMPLE_THIN_AFTER_DAYS": true, "RIVOLT_SAMPLE_THIN_DRY_RUN": true,
	"RIVOLT_PARALLAX": true, "RIVOLT_PARALLAX_CAPTURE": true, "RIVOLT_PARALLAX_DRIVE_DYNAMICS": true, "RIVOLT_PARALLAX_GPS": true,
	"RIVOLT_LEASE_GUARD": true, "RIVOLT_LEASE_SITE": true, "RIVOLT_ACQUIRE_ON_REQUEST": true, "RIVOLT_OWNER_DISCOVERY": true,
	"RIVOLT_FAST_TAKEOVER": true, "RIVOLT_TAKEOVER_LIMIT": true, "RIVOLT_TAKEOVER_FLEET_RPS": true, "RIVOLT_TAKEOVER_LOCAL_RPS": true,
	"RIVOLT_PERMIT_ENFORCE": true, "RIVOLT_RIVIAN_PERMIT": true, "RIVOLT_RIVIAN_SESSION_DAYS": true,
	"RIVOLT_TRIP_SHARE": true, "RIVOLT_RADAR": true, "RIVOLT_EVENTS": true, "RIVOLT_SERVER_EVENTS": true, "RIVOLT_FORWARD": true,
	"RIVOLT_HISTORY_IMPORT": true, "RIVOLT_APNS_LIVE": true,

	// Switches.
	"RIVOLT_ACCEPT_KRATOS_COOKIE": true, "RIVOLT_ADMIN_DEBUG_PROBES": true, "RIVOLT_ALLOW_NOOP_SEALER": true, "RIVOLT_APPLE_IAP_ACCEPT_SANDBOX": true,
	"RIVOLT_AUTH_BYPASS": true, "RIVOLT_BACKFILL": true, "RIVOLT_CHANGELOG": true, "RIVOLT_DESIGN_PREVIEW": true, "RIVOLT_DRIVE_DB_RESUME": true,
	"RIVOLT_ENGAGEMENT_EMAILS": true, "RIVOLT_FIRST_SCREEN": true, "RIVOLT_FORWARD_REPLAY_TEST": true, "RIVOLT_GEOCODE_OPEN_METEO": true,
	"RIVOLT_GROUP_LEAD": true, "RIVOLT_LANDING": true, "RIVOLT_NAV_COUNT": true, "RIVOLT_NO_STANDING_TOKENS": true,
	"RIVOLT_OIDC_TRUST_UNVERIFIED_EMAIL": true, "RIVOLT_OUTBOX_SHADOW": true, "RIVOLT_RECEIPT_ENERGY": true, "RIVOLT_RELEASE_SIGNAL": true,
	"RIVOLT_RIVIAN_EXPIRY_EMAILS": true, "RIVOLT_RIVIAN_LIVE_FORBIDDEN": true, "RIVOLT_SAMPLE_PARKED_DEDUPE": true, "RIVOLT_SIM_CONTROLS": true,
	"RIVOLT_SINGLE_OWNER": true, "RIVOLT_STRIPE_AUTOMATIC_TAX": true, "RIVOLT_TIRE_LOW_PUSH": true, "RIVOLT_TRUST_FIRST_PARTY_EMAILS": true,
	"RIVOLT_WS_FAST_REOPEN": true,
	// Dates and limits.
	"RIVOLT_AI_TASTE_DAILY_USD": true, "RIVOLT_APPLE_IAP_MIN_BUILD": true, "RIVOLT_APPLE_IAP_SANDBOX_MIN_BUILD": true,
	"RIVOLT_IOS_FULL_HISTORY_MIN_BUILD": true,
	"RIVOLT_DEMO_TILE_MAX_RANGE_KB":     true, "RIVOLT_DEMO_TILES_GLOBAL_PER_MIN": true, "RIVOLT_DEMO_TILES_MB_GLOBAL_PER_HOUR": true,
	"RIVOLT_DEMO_TILES_MB_PER_CLIENT_PER_HOUR": true, "RIVOLT_DEMO_TILES_PER_CLIENT_PER_MIN": true,
	"RIVOLT_DRAIN_GROUPS_PER_PASS": true, "RIVOLT_DRAIN_METRICS_INTERVAL": true, "RIVOLT_INGEST_DRIVE_WAIT_CAP": true,
	"RIVOLT_FREE_HISTORY_CUTOFF": true, "RIVOLT_FREE_YEAR_END": true, "RIVOLT_PRO_ONLY_FROM": true, "RIVOLT_PLANNER_PRO_FROM": true,
	"RIVOLT_OIDC_HYDRA_REMEMBER_FOR": true, "RIVOLT_TRIAL_DAYS": true, "RIVOLT_TRIAL_GRACE_DAYS": true,
	// Public addresses and names.
	"RIVOLT_ADMIN_URL": true, "RIVOLT_IOS_APP_URL": true, "RIVOLT_APP_CALLBACK_URL": true, "RIVOLT_MAIL_PROVIDER": true,
	"RIVOLT_APNS_TOPIC": true, "RIVOLT_APPLE_IAP_BUNDLE_ID": true, "RIVOLT_APPLE_IAP_PRODUCTS": true, "RIVOLT_IOS_APP_IDS": true,
	"RIVOLT_APP_ROLE": true, "RIVOLT_READONLY_ROLE": true, "RIVOLT_OPERATOR_ROLE": true, "RIVOLT_ARCHIVE_ENV": true,
	"RIVOLT_ARCHIVE_S3_BUCKET": true, "RIVOLT_ARCHIVE_S3_REGION": true, "RIVOLT_REDIS_KEY_PREFIX": true, "RIVOLT_HEALTH_NAMESPACE": true,
	"RIVOLT_POWER_STATE_TIMESTAMP": true, "RIVOLT_BOOKING_AFFILIATE_ID": true, "RIVOLT_IOS_APP_PT": true,
	"RIVOLT_KRATOS_COOKIE_HOST": true, "RIVOLT_STRIPE_PRICE_MONTHLY": true, "RIVOLT_STRIPE_PRICE_YEARLY": true,
	"RIVOLT_STRIPE_PAYMENT_METHOD_CONFIG": true, "RIVOLT_WEBAUTHN_ORIGINS": true, "RIVOLT_WEBAUTHN_RP_ID": true, "RIVOLT_WEBAUTHN_RP_NAME": true,
}

// oidcShown matches the public fields of a sign-in provider.
var oidcShown = regexp.MustCompile(`^RIVOLT_OIDC_[A-Z0-9]+_(DISPLAY_NAME|KIND|SCOPES|ISSUER)$`)

// podIdentity names what each pod is called, not how it is set: its name and its
// rollout hash differ on every pod and in every release, so they are left out.
var podIdentity = map[string]bool{"RIVOLT_POD_ID": true, "RIVOLT_POD_GENERATION": true}

func shown(name string) bool { return Shown[name] || oidcShown.MatchString(name) }

// pathURLs are public links whose path is part of the address.
var pathURLs = map[string]bool{"RIVOLT_IOS_APP_URL": true, "RIVOLT_APP_CALLBACK_URL": true}

// secretName matches the names of keys, passwords, tokens, credentials, private
// addresses and e-mail lists. It only decides what a hidden setting is called.
var secretName = regexp.MustCompile(`KEY|SECRET|TOKEN|PASSWORD|DSN|DATABASE|KEK|HMAC|CREDENTIAL|USERNAME|_ADDR(_|$)|AUD|EMAIL_|_TO$|ACCOUNTS|USERS|_USER$|_EMAILS?$|CLIENT_ID|TEAM_ID|ACCOUNT_ID|TEAM_DOMAIN|CIDR|ENDPOINT|_URL$|AGENTS|VEHICLE`)

// Why a setting has no value on the page.
const (
	StateSecret     = "secret"      // a secret: never recorded
	StateNotCleared = "not_cleared" // nobody has put it on Shown or recognised it as a secret
	StateWithheld   = "withheld"    // on Shown, but this value is not (or was not then) recorded
)

// Var is one setting. Value is nil for a setting that is set but not shown.
type Var struct {
	Name  string  `json:"name"`
	Value *string `json:"value,omitempty"`
	State string  `json:"state,omitempty"` // why Value is nil; set when read
}

// Classify drops service links (older reports hold them) and says why each
// hidden setting is hidden, by the lists of the running build.
func Classify(vars []Var) []Var {
	names := make([]string, len(vars))
	for i, v := range vars {
		names[i] = v.Name
	}
	links := serviceLinks(names)
	out := []Var{}
	for _, v := range vars {
		if links(v.Name) || podIdentity[v.Name] {
			continue
		}
		switch {
		case v.Value != nil:
			v.State = ""
		case shown(v.Name):
			v.State = StateWithheld
		case secretName.MatchString(strings.TrimPrefix(v.Name, "RIVOLT_")):
			v.State = StateSecret
		default:
			v.State = StateNotCleared
		}
		out = append(out, v)
	}
	return out
}

// serviceLinks tells which of names are variables Kubernetes adds for a Service
// (X_SERVICE_HOST, X_SERVICE_PORT*, X_PORT, X_PORT_8080_TCP_ADDR, ...): not
// settings. Every Service X is known by its X_SERVICE_HOST.
func serviceLinks(names []string) func(string) bool {
	var services []string
	for _, n := range names {
		if s, ok := strings.CutSuffix(n, "_SERVICE_HOST"); ok {
			services = append(services, s)
		}
	}
	return func(name string) bool {
		for _, s := range services {
			rest, ok := strings.CutPrefix(name, s+"_")
			if ok && serviceVar.MatchString(rest) {
				return true
			}
		}
		return false
	}
}

var serviceVar = regexp.MustCompile(`^(SERVICE_HOST|SERVICE_PORT(_[A-Z0-9_]+)?|PORT(_[0-9]+_(TCP|UDP|SCTP)(_(PROTO|PORT|ADDR))?)?)$`)

// Collect reads the RIVOLT_* settings from environ (os.Environ's form),
// sorted by name. An empty value is left out, as the code reads it as unset.
func Collect(environ []string) []Var {
	names := make([]string, len(environ))
	for i, kv := range environ {
		names[i], _, _ = strings.Cut(kv, "=")
	}
	links := serviceLinks(names)
	seen := map[string]bool{}
	var out []Var
	for _, kv := range environ {
		name, val, ok := strings.Cut(kv, "=")
		if !ok || !strings.HasPrefix(name, "RIVOLT_") || podIdentity[name] || links(name) || seen[name] || strings.TrimSpace(val) == "" {
			continue
		}
		seen[name] = true
		v := Var{Name: name}
		if shown(name) && !hidden(name, val) {
			s := val
			if len(s) > MaxValue {
				s = s[:MaxValue] + "…"
			}
			v.Value = &s
		}
		out = append(out, v)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// safeValue is what a shown value may contain: letters, digits and . _ - : /
// , = + only. Anything else (@ for userinfo, ? and # for query tokens, %,
// spaces, control characters) hides the value, whatever its name.
var safeValue = regexp.MustCompile(`^[A-Za-z0-9._:/,=+-]*$`)

// hidden reports a value that is not shown even when its name is on Shown:
// characters outside safeValue, or a URL that doesn't parse or carries a
// user, a query, a fragment or (unless the name is on pathURLs) a path other
// than "/".
func hidden(name, v string) bool {
	if !safeValue.MatchString(v) {
		return true
	}
	if strings.Contains(v, "://") {
		// A shown URL is an origin: a path could carry a token as well as a query could.
		u, err := url.Parse(v)
		return err != nil || u.User != nil || u.RawQuery != "" || u.Fragment != "" || (!pathURLs[name] && u.Path != "" && u.Path != "/") || u.Opaque != ""
	}
	return false
}

// Report is what one process records when it starts.
type Report struct {
	Pod       string    `json:"pod"`
	Site      string    `json:"site"`
	Role      string    `json:"role"`
	Version   string    `json:"version"`
	AdminOnly bool      `json:"admin_only"`
	Demo      bool      `json:"demo"`
	StartedAt time.Time `json:"started_at"`
	Vars      []Var     `json:"vars"`
	Running   bool      `json:"running"` // set when read: the pod touched its report within RunningWithin
}

// A running pod touches its report every TouchEvery; one not heard from for
// RunningWithin (three missed touches) is gone without having said so.
const (
	TouchEvery    = time.Minute
	RunningWithin = 3 * TouchEvery
)

// Write records r (replacing an earlier report from the same pod name) and
// drops reports older than Keep, in one transaction.
func Write(ctx context.Context, d *sql.DB, r Report) error {
	vars, err := json.Marshal(r.Vars)
	if err != nil {
		return fmt.Errorf("deploy config: encode: %w", err)
	}
	tx, err := d.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("deploy config: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO deploy_config_reports (pod, site, role, version, admin_only, demo, vars, started_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, now())
		ON CONFLICT (pod) DO UPDATE SET site = EXCLUDED.site, role = EXCLUDED.role, version = EXCLUDED.version,
			admin_only = EXCLUDED.admin_only, demo = EXCLUDED.demo, vars = EXCLUDED.vars, seen_at = now(),
			-- a restart in place (a crash loop) is not a new start: the page times a roll from it
			started_at = CASE WHEN deploy_config_reports.version = EXCLUDED.version THEN deploy_config_reports.started_at ELSE now() END`,
		r.Pod, r.Site, r.Role, r.Version, r.AdminOnly, r.Demo, vars); err != nil {
		return fmt.Errorf("deploy config: write: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM deploy_config_reports WHERE seen_at < now() - make_interval(secs => $1)`, Keep.Seconds()); err != nil {
		return fmt.Errorf("deploy config: prune: %w", err)
	}
	return tx.Commit()
}

// Touch says r's pod is still running. A row that is not there (pruned, or
// the first write failed) is written.
func Touch(ctx context.Context, d *sql.DB, r Report) error {
	res, err := d.ExecContext(ctx, `UPDATE deploy_config_reports SET seen_at = now() WHERE pod = $1`, r.Pod)
	if err != nil {
		return fmt.Errorf("deploy config: touch: %w", err)
	}
	if n, err := res.RowsAffected(); err == nil && n == 0 {
		return Write(ctx, d, r)
	}
	return nil
}

// stopped marks pod's report as no longer running: last heard from just longer
// ago than a running pod may be silent. Keep counts from there.
func stopped(ctx context.Context, d *sql.DB, pod string) error {
	if _, err := d.ExecContext(ctx, `UPDATE deploy_config_reports SET seen_at = now() - make_interval(secs => $2) WHERE pod = $1`,
		pod, (RunningWithin + time.Second).Seconds()); err != nil {
		return fmt.Errorf("deploy config: stopped: %w", err)
	}
	return nil
}

// KeepReporting writes r and says every TouchEvery that the pod is running,
// until stop closes (the pod is shutting down, and it says that too) or ctx
// ends. Best effort: what fails goes to failed and the next turn tries again.
func KeepReporting(ctx context.Context, stop <-chan struct{}, d *sql.DB, r Report, failed func(error)) {
	try := func(ctx context.Context, save func(context.Context) error) {
		wctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		if err := save(wctx); err != nil && ctx.Err() == nil {
			failed(err)
		}
	}
	try(ctx, func(c context.Context) error { return Write(c, d, r) })
	tick := time.NewTicker(TouchEvery)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-stop:
			try(context.WithoutCancel(ctx), func(c context.Context) error { return stopped(c, d, r.Pod) })
			return
		case <-tick.C:
			try(ctx, func(c context.Context) error { return Touch(c, d, r) })
		}
	}
}

// MaxReports bounds what Latest returns.
const MaxReports = 400

// Latest returns the reports younger than Keep, newest first.
func Latest(ctx context.Context, d *sql.DB) ([]Report, error) {
	rows, err := d.QueryContext(ctx, `
		SELECT pod, site, role, version, admin_only, demo, started_at, vars, seen_at >= now() - make_interval(secs => $3) FROM deploy_config_reports
		WHERE seen_at >= now() - make_interval(secs => $1)
		ORDER BY started_at DESC, pod LIMIT $2`, Keep.Seconds(), MaxReports, RunningWithin.Seconds())
	if err != nil {
		return nil, fmt.Errorf("deploy config: read: %w", err)
	}
	defer rows.Close()
	out := []Report{}
	for rows.Next() {
		var r Report
		var vars []byte
		if err := rows.Scan(&r.Pod, &r.Site, &r.Role, &r.Version, &r.AdminOnly, &r.Demo, &r.StartedAt, &vars, &r.Running); err != nil {
			return nil, fmt.Errorf("deploy config: scan: %w", err)
		}
		if err := json.Unmarshal(vars, &r.Vars); err != nil {
			return nil, fmt.Errorf("deploy config: decode %s: %w", r.Pod, err)
		}
		r.StartedAt = r.StartedAt.UTC()
		r.Vars = Classify(r.Vars)
		out = append(out, r)
	}
	return out, rows.Err()
}
