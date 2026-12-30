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

// notes prints the version's notes; stdout and stderr apart, as the release reads only stdout.
func (r notesRepo) notes(version string) (string, string, error) {
	c := exec.Command("bash", mustAbs(r.t, filepath.Join("..", "..", ".github", "ci", "release-notes.sh")), version)
	c.Dir = r.dir
	var out, errs strings.Builder
	c.Stdout, c.Stderr = &out, &errs
	err := c.Run()
	return out.String(), errs.String(), err
}

// Two changes that each add a note merge without a conflict, and the version's notes have both, after what its file already had.
func TestReleaseNotesPutTogether(t *testing.T) {
	r := newNotesRepo(t)
	r.commit("release-notes/v1.0.1.md", "- Already there.\n- iPhone: an earlier phone note.\n")
	r.git("checkout", "-q", "-b", "a")
	r.commit("release-notes/next/a-phone.md", "- iPhone: a phone change.") // no newline at the end
	r.git("checkout", "-q", "-b", "b", "main")
	r.commit("release-notes/next/b-web.md", "- A web change.\n\n")
	r.git("checkout", "-q", "main")
	r.git("merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "a", "a")
	r.git("merge", "-q", "--no-ff", "--no-gpg-sign", "-m", "b", "b")

	out, errs, err := r.notes("v1.0.1")
	want := "- Already there.\n- A web change.\n- iPhone: an earlier phone note.\n- iPhone: a phone change.\n"
	if err != nil || out != want {
		t.Errorf("notes: %v %q %q, want %q", err, out, errs, want)
	}
}

// A note an earlier release had is not said again, also when that release was a hotfix from another branch. A reused file name with new
// words is a new note.
func TestReleaseNotesLeaveOutWhatShipped(t *testing.T) {
	r := newNotesRepo(t)
	r.commit("release-notes/next/first.md", "- Shipped first.\n")
	r.git("tag", "v1.0.0")
	r.git("tag", "v1.0.1-rc.1") // a candidate releases nothing
	r.git("checkout", "-q", "-b", "release/1.0.1")
	r.commit("release-notes/next/hotfix.md", "- The hotfix.\n")
	if out, _, err := r.notes("v1.0.1"); err != nil || out != "- The hotfix.\n" {
		t.Errorf("hotfix: %v %q", err, out)
	}
	r.git("tag", "v1.0.1")
	r.git("checkout", "-q", "main")
	r.git("cherry-pick", "--no-gpg-sign", "release/1.0.1")
	r.commit("release-notes/next/later.md", "- A later change.\n")
	if out, _, err := r.notes("v1.0.2"); err != nil || out != "- A later change.\n" {
		t.Errorf("next version: %v %q", err, out)
	}
	r.commit("release-notes/next/first.md", "- Different words.\n")
	if out, _, err := r.notes("v1.0.2"); err != nil || out != "- Different words.\n- A later change.\n" {
		t.Errorf("reused name: %v %q", err, out)
	}
}

func TestReleaseNotesNameWhatIsMissing(t *testing.T) {
	r := newNotesRepo(t)
	if _, errs, err := r.notes("v1.0.1"); err == nil || !strings.Contains(errs, "no notes for v1.0.1: add release-notes/next/") {
		t.Errorf("no notes at all: %v %q", err, errs)
	}
	r.commit("release-notes/next/blank.md", " \n\n")
	r.commit("release-notes/next/good.md", "- A change.\n")
	out, errs, err := r.notes("v1.0.1")
	if err != nil || out != "- A change.\n" || !strings.Contains(errs, "empty note: release-notes/next/blank.md") {
		t.Errorf("an empty note is named and left out: %v %q %q", err, out, errs)
	}
}
