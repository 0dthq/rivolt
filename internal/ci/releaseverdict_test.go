package ci

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// verdict runs release-verdict.sh for a final in a throwaway repo: a v1.0.0 commit, then one more commit that carries the given files. gh says
// the build is green, releasectl accepts the no-rc reason. It returns the summary the script prints.
func verdict(t *testing.T, files map[string]string, extra ...string) string {
	t.Helper()
	repo := t.TempDir()
	run := func(name string, args ...string) {
		t.Helper()
		c := exec.Command(name, args...)
		c.Dir = repo
		c.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
		if out, err := c.CombinedOutput(); err != nil {
			t.Fatalf("%s %v: %v %s", name, args, err, out)
		}
	}
	run("git", "init", "-q", "-b", "main")
	run("git", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "first")
	run("git", "tag", "v1.0.0")
	for name, body := range files {
		p := filepath.Join(repo, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	run("git", "add", "-A")
	run("git", "commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "second")

	bin := t.TempDir()
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte("#!/usr/bin/env bash\necho 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	infra := t.TempDir()
	if err := os.MkdirAll(filepath.Join(infra, "ops", "release"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(infra, "ops", "release", "releasectl.py"), []byte("import sys\nsys.exit(0)\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := exec.Command("bash", mustAbs(t, filepath.Join("..", "..", ".github", "ci", "release-verdict.sh")))
	c.Dir = repo
	c.Env = append(os.Environ(), "PATH="+bin+":"+os.Getenv("PATH"), "VERSION=v1.0.1", "FINAL_BY_WORKFLOW=true", "NO_RC_REASON=fix the sign-in loop",
		"GH_REPO=o/r", "INFRA_DIR="+infra, "SHA=HEAD", "GITHUB_OUTPUT=", "GITHUB_STEP_SUMMARY=")
	c.Env = append(c.Env, extra...)
	out, err := c.CombinedOutput()
	if err != nil {
		t.Fatalf("verdict: %v %s", err, out)
	}
	return string(out)
}

// A final is refused, in the dry run and the real run (both read this verdict), when it has no notes in the commit to be tagged: the tag
// could not be taken back afterwards. A release candidate is never refused for notes.
func TestReleaseVerdictNeedsNotes(t *testing.T) {
	const want = "no notes for v1.0.1: add release-notes/next/"
	for name, files := range map[string]map[string]string{
		"no notes file":         nil,
		"empty notes file":      {"release-notes/v1.0.1.md": ""},
		"whitespace only":       {"release-notes/v1.0.1.md": " \n\t\n\n"},
		"another version's":     {"release-notes/v1.0.0.md": "other version\n"},
		"an empty waiting note": {"release-notes/next/x.md": "\n"},
	} {
		if out := verdict(t, files); !strings.Contains(out, want) || !strings.Contains(out, "WOULD REFUSE") {
			t.Errorf("%s: %q", name, out)
		}
	}
	for name, files := range map[string]map[string]string{
		"the version's file":  {"release-notes/v1.0.1.md": "- A fix.\n"},
		"only a waiting note": {"release-notes/next/a.md": "- A fix.\n"},
	} {
		if out := verdict(t, files); strings.Contains(out, "no notes") || !strings.Contains(out, "WOULD TAG v1.0.1") {
			t.Errorf("%s: %q", name, out)
		}
	}
	if out := verdict(t, nil, "RC=1", "FINAL_BY_WORKFLOW="); !strings.Contains(out, "WOULD TAG v1.0.1-rc.1") || !strings.Contains(out, "note: no notes for v1.0.1") {
		t.Errorf("rc without notes: %q", out)
	}
}
