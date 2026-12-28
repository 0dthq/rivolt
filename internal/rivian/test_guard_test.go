package rivian

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"
)

type noNetwork struct{ asked []string }

func (n *noNetwork) RoundTrip(r *http.Request) (*http.Response, error) {
	n.asked = append(n.asked, r.URL.String())
	return nil, errors.New("no network in this test")
}

// A client with its real addresses is stopped before anything is sent, on each of its ways out. The transport is a stub, so a broken guard
// reaches nothing either.
func TestGuardStopsRealAddresses(t *testing.T) {
	var said []string
	old := failTest
	failTest = func(msg string) { said = append(said, msg) }
	t.Cleanup(func() { failTest = old })

	ctx := context.Background()
	for name, tc := range map[string]struct {
		url  string
		call func(*LiveClient) error
	}{
		"gateway": {DefaultEndpoint, func(c *LiveClient) error {
			_, err := c.RawGraphQL(ctx, "x", `query x { y }`, nil)
			return err
		}},
		"charging probe": {DefaultChargingEndpoint, func(c *LiveClient) error {
			_, err := c.ChargingFieldProbe(ctx, "x", "")
			return err
		}},
		"websocket": {wsEndpoint, func(c *LiveClient) error {
			_, err := c.acquireMux(ctx)
			return err
		}},
	} {
		t.Run(name, func(t *testing.T) {
			said = nil
			net := &noNetwork{}
			h := &http.Client{Transport: net}
			c := NewLive().WithHTTPClient(h)
			c.wsHTTPClient = h
			c.Restore(Session{UserSessionToken: "tok", AppSessionToken: "app", CSRFToken: "csrf", AuthenticatedAt: time.Now()})
			if err := tc.call(c); !errors.Is(err, errRivianInTest) {
				t.Errorf("error %v", err)
			}
			if len(said) != 1 || !strings.Contains(said[0], tc.url) {
				t.Errorf("the test was not failed for %s: %q", tc.url, said)
			}
			if len(net.asked) != 0 {
				t.Errorf("requests left: %v", net.asked)
			}
		})
	}
}

func TestIsRivianHost(t *testing.T) {
	for u, want := range map[string]bool{
		DefaultEndpoint: true, DefaultChargingEndpoint: true, wsEndpoint: true, "https://RIVIAN.com./x": true, "https://rivian.com:443/x": true, "http://[::1": true,
		"http://127.0.0.1:1/rivian.com": false, "https://notrivian.com/x": false, "https://rivian.com.example/x": false,
	} {
		if isRivianHost(u) != want {
			t.Errorf("%s: want %v", u, want)
		}
	}
}

// A new way out must ask the guard too.
func TestEveryRequestPathAsksTestGuard(t *testing.T) {
	entries, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	total := 0
	for _, e := range entries {
		name := e.Name()
		if e.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") || name == "test_guard.go" {
			continue
		}
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		src := string(b)
		out := strings.Count(src, "http.NewRequest") + strings.Count(src, "websocket.Dial(")
		if asks := strings.Count(src, "refuseInTest("); asks != out {
			t.Errorf("%s: %d ways out, %d ask refuseInTest", name, out, asks)
		}
		total += out
	}
	if total == 0 {
		t.Error("found no way out: the scan is stale")
	}
}
