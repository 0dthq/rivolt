package deployconfig

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ExpectedDir is where the chart mounts the ConfigMap of what Git says each
// server part starts with (templates/expected-settings.yaml).
const ExpectedDir = "/etc/rivolt/expected"

// Expected is the settings Git gives one role on one site.
type Expected struct {
	Site string `json:"site"`
	Role string `json:"role"`
	Vars []Var  `json:"vars"`
}

// ReadRelease is the image tag Git's settings in dir were rendered with, empty
// when the chart does not publish it.
func ReadRelease(dir string) string {
	body, err := os.ReadFile(filepath.Join(dir, "release"))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(body))
}

// ReadExpected reads dir's <site>.<role>.json files, each a name-to-value
// object, and filters the values exactly as a pod's own are. A dir that is not
// there (nothing mounted) is no expectation, not an error.
func ReadExpected(dir string) ([]Expected, error) {
	files, err := filepath.Glob(filepath.Join(dir, "*.*.json"))
	if err != nil {
		return nil, fmt.Errorf("deploy config: expected: %w", err)
	}
	sort.Strings(files)
	out := []Expected{}
	for _, f := range files {
		site, role, ok := strings.Cut(strings.TrimSuffix(filepath.Base(f), ".json"), ".")
		if !ok || site == "" { // ..data and its like: the ConfigMap volume's own entries
			continue
		}
		body, err := os.ReadFile(f)
		if err != nil {
			return nil, fmt.Errorf("deploy config: expected: %w", err)
		}
		var vars map[string]string
		if err := json.Unmarshal(body, &vars); err != nil {
			return nil, fmt.Errorf("deploy config: expected %s: %w", filepath.Base(f), err)
		}
		environ := make([]string, 0, len(vars))
		for k, v := range vars {
			environ = append(environ, k+"="+v)
		}
		out = append(out, Expected{Site: site, Role: role, Vars: Classify(Collect(environ))})
	}
	return out, nil
}
