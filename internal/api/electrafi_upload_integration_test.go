//go:build integration

package api

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/apohor/rivolt/internal/metrics"
)

// An upload too large for memory is spooled to a temp file, which holds the person's drives and places: no request may leave it behind,
// whether the import works, fails or the connection drops.
func TestElectrafiUploadLeavesNoTempFile(t *testing.T) {
	e, _ := newHIEnv(t)
	d := e.api.d
	d.Metrics = metrics.New()
	r := chi.NewRouter()
	r.Post("/api/import/electrafi", handleImportElectrafi(d))
	r.Post("/api/import/electrafi/preview", handlePreviewElectrafi(d))
	e.h = r
	served := make(chan struct{}, 1)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		defer func() { served <- struct{}{} }()
		e.as(e.uid).ServeHTTP(w, req)
	}))
	defer srv.Close()

	dir := t.TempDir()
	t.Setenv("TMPDIR", dir)
	// A file the importer reads, made large by a column it ignores.
	pad := strings.Repeat("x", 8<<20)
	good := strings.TrimSpace(efHeader) + ",pad\n" + strings.ReplaceAll(efSession("2026-10-01", 1), "\n", ","+pad+"\n")
	bad := "not,an,export\n" + strings.Repeat("x", 45<<20)
	body := func(vehicle, file string) (*bytes.Buffer, string) {
		var buf bytes.Buffer
		mw := multipart.NewWriter(&buf)
		_ = mw.WriteField("vehicle_id", vehicle)
		_ = mw.WriteField("tz", "UTC")
		fw, _ := mw.CreateFormFile("file", "f.csv")
		_, _ = io.WriteString(fw, file)
		_ = mw.Close()
		return &buf, mw.FormDataContentType()
	}
	empty := func(what string) {
		t.Helper()
		<-served
		left, err := os.ReadDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		if len(left) != 0 {
			t.Errorf("%s left %d temp files", what, len(left))
			for _, f := range left {
				_ = os.Remove(dir + "/" + f.Name())
			}
		}
	}
	postTo := func(path, what, vehicle, file, want string) {
		t.Helper()
		buf, ct := body(vehicle, file)
		res, err := http.Post(srv.URL+path, ct, buf)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := io.ReadAll(res.Body)
		_ = res.Body.Close()
		if !strings.Contains(string(got), want) {
			t.Errorf("%s answered %d %.300s, want %q", what, res.StatusCode, got, want)
		}
		empty(what)
	}
	post := func(what, vehicle, file, want string) {
		t.Helper()
		postTo("/api/import/electrafi", what, vehicle, file, want)
	}

	post("an import that works", "rv-hi-a", good, `"Drives":1`)
	post("a file the importer cannot read", "rv-hi-a", bad, `"event":"error"`)
	post("another person's vehicle", "rv-someone-else", bad, "vehicle not found")

	// The preview reads the same upload and writes nothing.
	postTo("/api/import/electrafi/preview", "a preview", "rv-hi-a", bad, "")
	postTo("/api/import/electrafi/preview", "a preview for another person's vehicle", "rv-someone-else", bad, "vehicle not found")

	// The connection drops while the file is still being sent.
	buf, ct := body("rv-hi-a", bad)
	pr, pw := io.Pipe()
	go func() {
		_, _ = pw.Write(buf.Bytes()[:40<<20])
		_ = pw.CloseWithError(io.ErrUnexpectedEOF)
	}()
	req, _ := http.NewRequest(http.MethodPost, srv.URL+"/api/import/electrafi", pr)
	req.Header.Set("Content-Type", ct)
	if res, err := http.DefaultClient.Do(req); err == nil {
		_ = res.Body.Close()
	}
	empty("a connection dropped mid-upload")

	// The connection drops once the import has started.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	buf, ct = body("rv-hi-a", strings.ReplaceAll(good, "2026-10-01", "2026-10-02"))
	req, _ = http.NewRequestWithContext(ctx, http.MethodPost, srv.URL+"/api/import/electrafi", buf)
	req.Header.Set("Content-Type", ct)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := res.Body.Read(make([]byte, 16)); err != nil {
		t.Fatal(err)
	}
	cancel()
	_ = res.Body.Close()
	empty("a connection dropped during the import")
}
