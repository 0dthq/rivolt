package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/webcarry"
)

func getAppPage(t *testing.T, h http.Handler, name string) (int, appPageResponse) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/app/pages/"+name, nil))
	var out appPageResponse
	if rec.Code == http.StatusOK {
		if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
			t.Fatal(err)
		}
	}
	return rec.Code, out
}

func TestAppPagesServeTheBundlesOwnText(t *testing.T) {
	carry := t.TempDir()
	if err := os.MkdirAll(filepath.Join(carry, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Another build's Terms, carried for a rolling update: never the answer.
	if err := os.WriteFile(filepath.Join(carry, "assets", "terms-zzzzzzzz.md"), []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}
	web, _ := webcarry.WithCarry(fstest.MapFS{
		"index.html":                          {Data: []byte("x")},
		"assets/terms-Ab_-1234.md":            {Data: []byte("# Terms")},
		"assets/terms-2026-10-23-abcdefgh.md": {Data: []byte("# October")},
		"assets/terms-2026-11-27-abcdefgh.md": {Data: []byte("# November")},
		"assets/support-abcdefgh.md":          {Data: []byte("# Support")},
		"assets/private-notes-abcdefgh.md":    {Data: []byte("not a page")},
		"assets/index-abcdefgh.js":            {Data: []byte("js")},
	}, carry)
	r := chi.NewRouter()
	r.Get("/api/app/pages/{name}", handleAppPage(web))

	code, p := getAppPage(t, r, "terms")
	if code != 200 || p.Markdown != "# Terms" || !reflect.DeepEqual(p.Earlier, []string{"2026-11-27", "2026-10-23"}) {
		t.Fatalf("terms: %d %+v", code, p)
	}
	if code, p = getAppPage(t, r, "terms-2026-10-23"); code != 200 || p.Markdown != "# October" || p.Earlier != nil {
		t.Fatalf("archived terms: %d %+v", code, p)
	}
	if code, p = getAppPage(t, r, "support"); code != 200 || p.Markdown != "# Support" {
		t.Fatalf("support: %d %+v", code, p)
	}
	for _, name := range []string{"private-notes", "index", "privacy", "terms-2020-01-01", "..%2Findex.html"} {
		if code, _ := getAppPage(t, r, name); code != 404 {
			t.Errorf("%s: %d, want 404", name, code)
		}
	}
}

// Every page the app may ask for is a file the web build has, and every archived Terms text has the name the date rule expects.
func TestAppPageNamesAreWebContentFiles(t *testing.T) {
	dir := filepath.Join("..", "..", "web", "src", "content")
	for name := range appPageNames {
		if _, err := os.Stat(filepath.Join(dir, name+".md")); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range entries {
		n, ok := strings.CutSuffix(e.Name(), ".md")
		if ok && !appPageNames[n] && !appTermsArchive.MatchString(n) {
			t.Errorf("%s is a web page the app can't show: add it to appPageNames", e.Name())
		}
	}
}
