//go:build integration

package integration_test

import (
	"context"
	"net/netip"
	"net/url"
	"strings"
	"testing"

	"github.com/moby/moby/api/types/container"
	"github.com/moby/moby/api/types/network"
	"github.com/testcontainers/testcontainers-go"
)

// startOnFreePorts starts a container that has to know its own host ports before it runs (Ory puts its public URL into
// redirects, so a mapped random port would not match). freePort closes the port before Docker binds it, so another process
// can take it in between: only that error is retried, with new ports.
func startOnFreePorts(ctx context.Context, t *testing.T, pick func(*testing.T) string, inPublic, inAdmin string,
	build func(public, admin string) testcontainers.ContainerRequest) (public, admin string) {
	t.Helper()
	for attempt := 1; ; attempt++ {
		pubPort, admPort := pick(t), pick(t)
		public, admin = "http://127.0.0.1:"+pubPort, "http://127.0.0.1:"+admPort
		req := build(public, admin)
		req.ExposedPorts = []string{inPublic, inAdmin}
		req.HostConfigModifier = func(hc *container.HostConfig) {
			hc.PortBindings = network.PortMap{
				network.MustParsePort(inPublic): {{HostIP: netip.MustParseAddr("127.0.0.1"), HostPort: pubPort}},
				network.MustParsePort(inAdmin):  {{HostIP: netip.MustParseAddr("127.0.0.1"), HostPort: admPort}},
			}
		}
		c, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{ContainerRequest: req, Started: true})
		if err == nil {
			t.Cleanup(func() { _ = c.Terminate(context.Background()) })
			return public, admin
		}
		testcontainers.CleanupContainer(t, c)
		taken := strings.Contains(err.Error(), "port is already allocated") || strings.Contains(err.Error(), "address already in use")
		if !taken || attempt == 3 {
			t.Fatalf("start %s: %v", req.Image, err)
		}
		t.Logf("start %s: a port was taken after it was picked, trying others: %v", req.Image, err)
	}
}

// The port a first try picks is already bound (by another container): the start succeeds on other ports.
func TestAContainerWhosePickedPortIsTakenStartsOnAnother(t *testing.T) {
	ctx := context.Background()
	first, _ := startHydra(ctx, t)
	u, err := url.Parse(first)
	if err != nil {
		t.Fatal(err)
	}
	picked := 0
	second, _ := startHydraOn(ctx, t, func(t *testing.T) string {
		picked++
		if picked == 1 {
			return u.Port()
		}
		return freePort(t)
	})
	if second == first || picked != 4 {
		t.Errorf("second Hydra at %s after %d port picks, want other ports on a second try", second, picked)
	}
}
