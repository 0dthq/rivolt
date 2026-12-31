package deployconfig

import (
	"regexp"
	"strings"
	"testing"
)

var publicURLs = map[string]bool{"RIVOLT_PUBLIC_BASE_URL": true, "RIVOLT_BASE_URL": true, "RIVOLT_APP_URL": true,
	"RIVOLT_ADMIN_URL": true, "RIVOLT_IOS_APP_URL": true, "RIVOLT_APP_CALLBACK_URL": true}

// Settings whose names only sound secret: switches, limits, a key prefix.
var switches = map[string]bool{"RIVOLT_NO_STANDING_TOKENS": true, "RIVOLT_ENGAGEMENT_EMAILS": true, "RIVOLT_RIVIAN_EXPIRY_EMAILS": true,
	"RIVOLT_OIDC_TRUST_UNVERIFIED_EMAIL": true, "RIVOLT_TRUST_FIRST_PARTY_EMAILS": true,
	"RIVOLT_REDIS_KEY_PREFIX": true, "RIVOLT_DRAIN_GROUPS_PER_PASS": true, "RIVOLT_AUTH_BYPASS": true}

// A secret-looking name can never be put on Shown.
func TestShownHoldsNoSecrets(t *testing.T) {
	secret := regexp.MustCompile(`KEY|SECRET|TOKEN|PASSWORD|PASS\b|DSN|DATABASE|KEK|HMAC|PRIVATE|COOKIE_SECRET|CREDENTIAL|USERNAME|ADDR|EMAILS?$|ACCOUNTS|USERS|AUD`)
	for n := range Shown {
		if !strings.HasPrefix(n, "RIVOLT_") {
			t.Errorf("%s: Shown holds RIVOLT_* names only", n)
		}
		if secret.MatchString(strings.TrimPrefix(n, "RIVOLT_")) && !switches[n] {
			t.Errorf("%s looks like a secret or a private list and must not be shown", n)
		}
		// A URL setting can point at a private service with a token in it: only the public origins are shown.
		if strings.HasSuffix(n, "_URL") && !publicURLs[n] {
			t.Errorf("%s: only the public origins (%v) may be shown among the URLs", n, publicURLs)
		}
	}
}

func TestCollect(t *testing.T) {
	long := strings.Repeat("x", MaxValue+5)
	got := Collect([]string{
		"RIVOLT_SITE=lab",
		"RIVOLT_STRIPE_SECRET_KEY=sk_live_abc",
		"RIVOLT_REDIS_PASSWORD=hunter2",
		"RIVOLT_NOT_LISTED_YET=whatever",
		"RIVOLT_LOG_LEVEL=",                      // empty: unset
		"RIVOLT_BASE_URL=https://u:p@rivolt.dev", // shown name, but it carries credentials
		"RIVOLT_PUBLIC_BASE_URL=" + long,
		"RIVOLT_SITE=cloud", // a repeat: the first one counts, as in os.Getenv
		"HOME=/root",
		"RIVOLT_SERVICE_HOST=10.0.0.1", "RIVOLT_SERVICE_PORT=8080", "RIVOLT_SERVICE_PORT_HTTP=8080", // Kubernetes service links
		"RIVOLT_PORT=tcp://10.0.0.1:8080", "RIVOLT_PORT_8080_TCP_ADDR=10.0.0.1",
		"RIVOLT_ROLE=api",
	})
	type row struct {
		name  string
		value string
		shown bool
	}
	want := []row{
		{"RIVOLT_BASE_URL", "", false},
		{"RIVOLT_NOT_LISTED_YET", "", false},
		{"RIVOLT_PUBLIC_BASE_URL", long[:MaxValue] + "…", true},
		{"RIVOLT_REDIS_PASSWORD", "", false},
		{"RIVOLT_ROLE", "api", true},
		{"RIVOLT_SITE", "lab", true},
		{"RIVOLT_STRIPE_SECRET_KEY", "", false},
	}
	if len(got) != len(want) {
		t.Fatalf("got %d vars, want %d: %+v", len(got), len(want), got)
	}
	for i, w := range want {
		g := got[i]
		if g.Name != w.name || (g.Value != nil) != w.shown || (w.shown && *g.Value != w.value) {
			t.Errorf("%d: got %s=%v, want %+v", i, g.Name, g.Value, w)
		}
	}
	for _, g := range got {
		if g.Value != nil && (strings.Contains(*g.Value, "sk_live") || strings.Contains(*g.Value, "hunter2") || strings.Contains(*g.Value, "u:p@")) {
			t.Fatalf("a secret was recorded: %s", g.Name)
		}
	}
}

// A shown name whose value carries anything that could be a credential is
// recorded without its value.
func TestCollectHidesCredentialShapes(t *testing.T) {
	for _, v := range []string{
		"https://u:p%zz@h",            // userinfo that doesn't parse
		"https://rivolt.dev\x01",      // control character
		"https://rivolt.dev\x7f",      // DEL
		"https://u:p@[::1",            // userinfo, broken host
		"https://u:p@host/%zz",        // userinfo, broken path
		"u:p@host",                    // userinfo, no scheme
		"a,https://u:p@x",             // userinfo inside a list
		"https://rivolt.dev/?token=s", // query token
		"https://rivolt.dev/#access_token=s",
		"https://rivolt.dev/x?y",
		"has space",
		"tab\there",
		"100%",
		"https://u@rivolt.dev",
		"https://h:x:1/a",                    // only safe characters, but no valid URL
		"rivolt.dev?token=s",                 // a query with no scheme
		"https://hooks.example/T0/B1/abcdef", // a token in the path
		"https://rivolt.dev/a",
	} {
		got := Collect([]string{"RIVOLT_BASE_URL=" + v})
		if len(got) != 1 || got[0].Value != nil {
			t.Errorf("%q was shown: %+v", v, got)
		}
	}
	for _, v := range []string{"https://rivolt.dev", "https://admin.rivolt.dev/", "http://localhost:8080", "lab", "0.25", "a,b", "k=v"} {
		got := Collect([]string{"RIVOLT_BASE_URL=" + v})
		if len(got) != 1 || got[0].Value == nil || *got[0].Value != v {
			t.Errorf("%q was hidden: %+v", v, got)
		}
	}
}

// Kubernetes adds variables for every Service in the namespace; none are settings.
func TestCollectDropsEveryServiceLink(t *testing.T) {
	got := Collect([]string{
		"RIVOLT_SERVICE_HOST=10.0.0.1", "RIVOLT_PORT=tcp://10.0.0.1:80",
		"RIVOLT_ADMIN_SERVICE_HOST=10.0.0.2", "RIVOLT_ADMIN_SERVICE_PORT=80", "RIVOLT_ADMIN_SERVICE_PORT_HTTP=80",
		"RIVOLT_ADMIN_PORT=tcp://10.0.0.2:80", "RIVOLT_ADMIN_PORT_80_TCP_ADDR=10.0.0.2",
		"RIVOLT_PG_RW_SERVICE_HOST=10.0.0.3", "RIVOLT_PG_RW_PORT_5432_TCP=tcp://10.0.0.3:5432",
		"RIVOLT_ADMIN_ONLY=1",
	})
	if len(got) != 1 || got[0].Name != "RIVOLT_ADMIN_ONLY" {
		t.Fatalf("got %+v", got)
	}
}

// A hidden setting says why: a secret, a value that can't be shown, or a name nobody has decided on yet.
func TestClassify(t *testing.T) {
	on := "1"
	got := Classify([]Var{
		{Name: "RIVOLT_KEK"}, {Name: "RIVOLT_REDIS_ADDR"}, {Name: "RIVOLT_ADMIN_EMAILS"}, {Name: "RIVOLT_OIDC_GOOGLE_CLIENT_SECRET"},
		{Name: "RIVOLT_SOMETHING_NEW"}, {Name: "RIVOLT_SINGLE_OWNER"}, {Name: "RIVOLT_SITE", Value: &on},
		{Name: "RIVOLT_ADMIN_PORT_80_TCP_ADDR"}, {Name: "RIVOLT_ADMIN_SERVICE_HOST"},
	})
	want := map[string]string{
		"RIVOLT_KEK": StateSecret, "RIVOLT_REDIS_ADDR": StateSecret, "RIVOLT_ADMIN_EMAILS": StateSecret, "RIVOLT_OIDC_GOOGLE_CLIENT_SECRET": StateSecret,
		"RIVOLT_SOMETHING_NEW": StateNotCleared, "RIVOLT_SINGLE_OWNER": StateWithheld, "RIVOLT_SITE": "",
	}
	if len(got) != len(want) {
		t.Fatalf("service links must go from old reports too: %+v", got)
	}
	for _, v := range got {
		if v.State != want[v.Name] {
			t.Errorf("%s: state %q, want %q", v.Name, v.State, want[v.Name])
		}
	}
}

func TestShownCoversTheHarmlessSettings(t *testing.T) {
	got := Collect([]string{
		"RIVOLT_SINGLE_OWNER=1", "RIVOLT_WS_FAST_REOPEN=1", "RIVOLT_PRO_ONLY_FROM=2027-01-01T00:00:00Z", "RIVOLT_PLANNER_PRO_FROM=2027-01-01",
		"RIVOLT_MAIL_PROVIDER=cloudflare", "RIVOLT_OIDC_GOOGLE_ISSUER=https://accounts.google.com", "RIVOLT_IOS_APP_URL=https://apps.apple.com/app/id1",
	})
	for _, v := range got {
		if v.Value == nil {
			t.Errorf("%s is not shown", v.Name)
		}
	}
}

// A pod's own name and rollout hash differ on every pod and in every release: they are not settings, and old reports hold them too.
func TestPodIdentityIsNotASetting(t *testing.T) {
	got := Collect([]string{"RIVOLT_POD_ID=rivolt-api-7c9", "RIVOLT_POD_GENERATION=7c9", "RIVOLT_ROLE=api"})
	if len(got) != 1 || got[0].Name != "RIVOLT_ROLE" {
		t.Errorf("Collect = %+v, want RIVOLT_ROLE only", got)
	}
	v := "x"
	old := Classify([]Var{{Name: "RIVOLT_POD_ID", Value: &v}, {Name: "RIVOLT_POD_GENERATION"}, {Name: "RIVOLT_ROLE", Value: &v}})
	if len(old) != 1 || old[0].Name != "RIVOLT_ROLE" {
		t.Errorf("Classify = %+v, want RIVOLT_ROLE only", old)
	}
}
