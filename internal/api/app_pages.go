package api

import (
	"io/fs"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
)

// The public text pages (Terms, Privacy, Support and the guides) for the iPhone app, which draws them itself instead of sending the person to
// the website. The text is the very file the web page shows: Vite puts web/src/content/<name>.md in the bundle as assets/<name>-<hash>.md, so there
// is one copy and the app can't show an older one. Public and static, like the pages themselves; nothing about a person is read or sent.

// appPageNames are the pages served, and the file names they have. The archived Terms are found by their date (appTermsArchive).
var appPageNames = map[string]bool{"terms": true, "privacy": true, "support": true, "safe-to-connect": true, "driver-account": true, "r2": true,
	"credits": true, "moving-from-electrafi": true}

var (
	appPageFile     = regexp.MustCompile(`^(.+)-[A-Za-z0-9_-]{8}\.md$`)
	appTermsArchive = regexp.MustCompile(`^terms-(\d{4}-\d{2}-\d{2})$`)
)

// appPageResponse is GET /api/app/pages/{name}; the app's SitePage decodes it.
type appPageResponse struct {
	Name     string `json:"name"`
	Markdown string `json:"markdown"`
	// Earlier is on "terms" only: the dates of the archived versions, newest first; each is the page "terms-<date>".
	Earlier []string `json:"earlier,omitempty"`
}

// appPages lists the pages in this build's own bundle. The assets other builds carry (webcarry) are never listed, so an older text can't be picked.
func appPages(web fs.FS) (files map[string]string, archive []string) {
	files = map[string]string{}
	if web == nil {
		return files, nil
	}
	entries, err := fs.ReadDir(web, "assets")
	if err != nil {
		return files, nil // a build without the web app
	}
	for _, e := range entries {
		m := appPageFile.FindStringSubmatch(e.Name())
		if m == nil {
			continue
		}
		if d := appTermsArchive.FindStringSubmatch(m[1]); d != nil {
			archive = append(archive, d[1])
		} else if !appPageNames[m[1]] {
			continue
		}
		files[m[1]] = "assets/" + e.Name()
	}
	sort.Sort(sort.Reverse(sort.StringSlice(archive)))
	return files, archive
}

func handleAppPage(web fs.FS) http.HandlerFunc {
	files, archive := appPages(web)
	return func(w http.ResponseWriter, r *http.Request) {
		name := chi.URLParam(r, "name")
		file, ok := files[name]
		if !ok {
			writeJSON(w, http.StatusNotFound, errorBody{Error: "no such page"})
			return
		}
		b, err := fs.ReadFile(web, file)
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, errorBody{Error: "couldn't read the page"})
			return
		}
		resp := appPageResponse{Name: name, Markdown: strings.ToValidUTF8(string(b), "")}
		if name == "terms" {
			resp.Earlier = archive
		}
		w.Header().Set("Cache-Control", "public, max-age=300")
		writeJSON(w, http.StatusOK, resp)
	}
}
