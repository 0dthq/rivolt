package rivian

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"runtime/debug"
	"strings"
	"testing"
)

var errRivianInTest = errors.New("rivian: a test may not reach a Rivian host")

// failTest ends the test binary. Not a panic: the monitors and net/http recover those, and the test would pass.
var failTest = func(msg string) {
	fmt.Fprintf(os.Stderr, "FAIL: %s\n%s", msg, debug.Stack())
	os.Exit(1)
}

// refuseInTest stops a request to a real Rivian host in a test binary; in the server it does nothing. Every place that opens a connection asks
// it (TestEveryRequestPathAsksTestGuard), because a client whose endpoints are only partly replaced falls back to the real addresses.
func refuseInTest(rawURL string) error {
	if !testing.Testing() || !isRivianHost(rawURL) {
		return nil
	}
	failTest("a test tried to reach Rivian at " + rawURL + "; point the client at a fake server (WithEndpoint, WithChargingEndpoint, WithWSEndpoint)")
	return errRivianInTest
}

func isRivianHost(rawURL string) bool {
	u, err := url.Parse(rawURL)
	if err != nil {
		return true // not readable, so not known to be a fake server
	}
	h := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	return h == "rivian.com" || strings.HasSuffix(h, ".rivian.com")
}
