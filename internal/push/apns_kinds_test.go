package push

import (
	"os"
	"path/filepath"
	"regexp"
	"testing"
)

// sentKinds reads the package's own source for every kind a payload is built with, so a new kind is checked without anyone adding it to a list.
func sentKinds(t *testing.T) []string {
	t.Helper()
	files, err := filepath.Glob("*.go")
	if err != nil {
		t.Fatal(err)
	}
	lit := regexp.MustCompile(`\bKind:\s*"([a-z_]+)"`)
	seen := map[string]bool{}
	var out []string
	for _, f := range files {
		if regexp.MustCompile(`_test\.go$`).MatchString(f) {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range lit.FindAllStringSubmatch(string(b), -1) {
			if !seen[m[1]] {
				seen[m[1]] = true
				out = append(out, m[1])
			}
		}
	}
	if len(out) < 8 { // 8 since the software update push stopped
		t.Fatalf("found only %d kinds in the source (%v): the pattern no longer matches how payloads are built", len(out), out)
	}
	return out
}

// Every kind the service sends must be storable for the app and have a decision on who gets it on an iPhone. A kind missing from either is
// dropped without a word (network_confirm and trip_recap were, and left_open and tire_low before them).
func TestEverySentKindReachesTheApp(t *testing.T) {
	// The preference that carries each kind on an iPhone. "" means every signed-in iPhone of the account: the caller has checked the choice.
	decision := map[string]func(*Preferences){
		"charging_done":    func(p *Preferences) { p.OnChargingDone = true },
		"network_confirm":  func(p *Preferences) { p.OnChargingDone = true }, // as on the web
		"plug_in_reminder": func(p *Preferences) { p.OnPlugInReminder = true },
		"software_update":  func(p *Preferences) { p.OnSoftwareUpdate = true },
		"milestone":        func(p *Preferences) { p.OnMilestones = true },
		"left_open":        func(p *Preferences) { p.OnLeftOpen = true },
		"tire_low":         func(p *Preferences) { p.OnTireLow = true },
		"peak_rate":        func(p *Preferences) { p.OnPeakRate = true },
		"trip_tomorrow":    func(p *Preferences) { p.OnTripTomorrow = true },
		"next_stop":        nil, // the saved trip's own switch, checked before the send
		"trip_recap":       nil, // the account's own switch (Settings, Trip recap), checked before the send
		"test":             nil, // the person's own test
	}
	for _, k := range sentKinds(t) {
		set, ok := decision[k]
		if !ok {
			t.Errorf("kind %q has no iPhone decision: add it here and to apnsSelector", k)
			continue
		}
		if !notificationKinds[k] {
			t.Errorf("kind %q cannot be stored for the app, so an iPhone never gets it", k)
		}
		if set == nil {
			continue
		}
		var only Preferences
		set(&only)
		if !apnsSelector(k, only) {
			t.Errorf("kind %q is not sent to an iPhone that has its switch on", k)
		}
		if apnsSelector(k, Preferences{}) {
			t.Errorf("kind %q is sent to an iPhone with every switch off", k)
		}
	}
}

// The stored tap target is one installed apps can open: the fast charge confirm goes to Money (they open Home for a recorded charge's id).
func TestAppTarget(t *testing.T) {
	const charge = "/charges/live_01-234_c_1766000000#pricing"
	if got := appTarget("network_confirm", charge); got != "/money" {
		t.Errorf("network_confirm: %q, want /money", got)
	}
	if got := appTarget("trip_recap", "/plan?trip=ab-1&tab=pva"); got != "/plan?trip=ab-1&tab=pva" {
		t.Errorf("trip_recap: %q", got)
	}
	if got := appTarget("charging_done", "https://evil.example/x"); got != "/" {
		t.Errorf("an outside link: %q, want /", got)
	}
}
