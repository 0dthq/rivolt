package ci

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

type notesRepo struct {
	t   *testing.T
	dir string
}

func newNotesRepo(t *testing.T) notesRepo {
	t.Helper()
	r := notesRepo{t, t.TempDir()}
	r.git("init", "-q", "-b", "main")
	r.git("commit", "-q", "--allow-empty", "--no-gpg-sign", "-m", "first")
	return r
}

func (r notesRepo) git(args ...string) string {
	r.t.Helper()
	c := exec.Command("git", args...)
	c.Dir = r.dir
	c.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@t", "GIT_COMMITTER_NAME=t", "GIT_COMMITTER_EMAIL=t@t")
	out, err := c.CombinedOutput()
	if err != nil {
		r.t.Fatalf("git %v: %v %s", args, err, out)
	}
	return string(out)
}

func (r notesRepo) commit(name, body string) {
	r.t.Helper()
	p := filepath.Join(r.dir, name)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		r.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
		r.t.Fatal(err)
	}
	r.git("add", "-A")
	r.git("commit", "-q", "--no-gpg-sign", "-m", name)
}

func (r notesRepo) join() (string, error) {
	c := exec.Command("bash", mustAbs(r.t, filepath.Join("..", "..", ".github", "ci", "join-release-notes.sh")), "v1.0.1")
	c.Dir = r.dir
	out, err := c.CombinedOutput()
	return string(out), err
}

func (r notesRepo) read(name string) string {
	b, err := os.ReadFile(filepath.Join(r.dir, name))
	if err != nil {
		r.t.Fatal(err)
	}
	return string(b)
}

// Two changes that each add a note merge without a conflict, and the version's file gets both, after what it already had.
func TestJoinReleaseNotes(t *testing.T) {
	r := newNotesRepo(t)
	r.commit("release-notes/v1.0.1.md", "- Already there.\n- iPhone: an earlier phone note.\n")
	r.git("checkout", "-q", "-b", "a")
	r.commit("release-notes/next/a-phone.md", "- iPhone: a phone change.") // no newline at the end
	r.git("checkout", "-q", "-b", "b", "main")
	r.commit("release-notes/next/b-web.md", "- A web change.\n\n")
	r.git("checkout", "-q", "main")
	r.git("merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "a", "a")
	r.git("merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "b", "b")

	if out, err := r.join(); err != nil {
		t.Fatalf("join: %v %s", err, out)
	}
	want := "- Already there.\n- A web change.\n- iPhone: an earlier phone note.\n- iPhone: a phone change.\n"
	if got := r.read("release-notes/v1.0.1.md"); got != want {
		t.Errorf("joined notes:\n%q\nwant:\n%q", got, want)
	}
	if left := r.git("ls-files", "release-notes/next"); left != "" {
		t.Errorf("parts left behind: %q", left)
	}
}

func TestJoinReleaseNotesNamesWhatIsMissing(t *testing.T) {
	r := newNotesRepo(t)
	if out, err := r.join(); err == nil || !strings.Contains(out, "release-notes/v1.0.1.md is missing or empty") {
		t.Errorf("no notes at all: %v %q", err, out)
	}
	r.commit("release-notes/next/blank.md", " \n\n")
	r.commit("release-notes/next/good.md", "- A change.\n")
	out, err := r.join()
	if err == nil || !strings.Contains(out, "empty note: release-notes/next/blank.md") {
		t.Errorf("an empty note: %v %q", err, out)
	}
	if _, err := os.Stat(filepath.Join(r.dir, "release-notes/v1.0.1.md")); err == nil {
		t.Error("an empty note must leave everything as it was")
	}
}

// The verdict names a note that is not yet in the version's file: it would be left out of the version that ships its change.
func TestReleaseVerdictNamesWaitingNotes(t *testing.T) {
	out := verdict(t, map[string]string{"release-notes/v1.0.1.md": "- A fix.\n", "release-notes/next/late.md": "- A late one.\n"})
	if !strings.Contains(out, "WOULD REFUSE") || !strings.Contains(out, "notes not yet in release-notes/v1.0.1.md: release-notes/next/late.md.") {
		t.Errorf("waiting note: %q", out)
	}
}
