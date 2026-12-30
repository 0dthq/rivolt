package ci

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// greenGh answers as a green repository: one build run, and a finished, green nightly.
const greenGh = `#!/usr/bin/env bash
case "$*" in
  *e2e-nightly.yml*) echo '[{"databaseId":7,"status":"completed"}]' ;;
  "run view"*) echo '{"jobs":[{"name":"e2e (all chromium 1/3)","conclusion":"success"},{"name":"report","conclusion":"success"}]}' ;;
  *) echo 1 ;;
esac
`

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
	if err := os.WriteFile(filepath.Join(bin, "gh"), []byte(greenGh), 0o755); err != nil {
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

// withScript is a tree that puts its notes together at release time.
func withScript(t *testing.T, files map[string]string) map[string]string {
	t.Helper()
	script, err := os.ReadFile(filepath.Join("..", "..", ".github", "ci", "release-notes.sh"))
	if err != nil {
		t.Fatal(err)
	}
	all := map[string]string{".github/ci/release-notes.sh": string(script)}
	for name, body := range files {
		all[name] = body
	}
	return all
}

// A release is never held back for want of notes: the verdict names what is missing.
func TestReleaseVerdictNamesMissingNotes(t *testing.T) {
	for name, c := range map[string]struct {
		files map[string]string
		want  string
	}{
		"no notes":              {nil, "note: no notes for v1.0.1: it says 'Fixes and improvements.'"},
		"an empty waiting note": {map[string]string{"release-notes/next/x.md": "\n"}, "note: empty note: release-notes/next/x.md"},
		"only a waiting note":   {map[string]string{"release-notes/next/a.md": "- A fix.\n"}, "WOULD TAG v1.0.1"},
	} {
		if out := verdict(t, withScript(t, c.files)); !strings.Contains(out, c.want) || !strings.Contains(out, "WOULD TAG v1.0.1") {
			t.Errorf("%s: %q", name, out)
		}
	}
}

// A commit from before release-notes.sh is published by its own workflows, which want the version's file: a final without it is refused
// before the tag exists, also when it has next/ files (a cherry-picked fix). Its release candidate is not.
func TestReleaseVerdictOlderTreeNeedsItsFile(t *testing.T) {
	const want = "refuse: release-notes/v1.0.1.md missing or empty in "
	for name, files := range map[string]map[string]string{
		"no notes":          nil,
		"whitespace only":   {"release-notes/v1.0.1.md": " \n\t\n\n"},
		"only a next/ note": {"release-notes/next/a.md": "- A fix.\n"},
	} {
		if out := verdict(t, files); !strings.Contains(out, want) || !strings.Contains(out, "echo '- Fixes and improvements.' > release-notes/v1.0.1.md") {
			t.Errorf("%s: %q", name, out)
		}
	}
	if out := verdict(t, map[string]string{"release-notes/v1.0.1.md": "- A fix.\n"}); !strings.Contains(out, "WOULD TAG v1.0.1") {
		t.Errorf("with its file: %q", out)
	}
	if out := verdict(t, nil, "RC=1", "FINAL_BY_WORKFLOW="); !strings.Contains(out, "WOULD TAG v1.0.1-rc.1") {
		t.Errorf("rc: %q", out)
	}
}
