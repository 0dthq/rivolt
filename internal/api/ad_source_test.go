package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestAskApple(t *testing.T) {
	ptr := func(n int64) *int64 { return &n }
	same := func(a, b *int64) bool { return (a == nil && b == nil) || (a != nil && b != nil && *a == *b) }
	for _, c := range []struct {
		name              string
		codes             []int
		body              string
		calls             int
		known, fromAd     bool
		campaign, keyword *int64
	}{
		{"from an ad", []int{200}, `{"attribution":true,"orgId":5,"campaignId":42,"adGroupId":7,"keywordId":99,"clickDate":"2027-01-02T10:00Z"}`, 1, true, true, ptr(42), ptr(99)},
		{"search match has no keyword", []int{200}, `{"attribution":true,"campaignId":42}`, 1, true, true, ptr(42), nil},
		{"not from an ad", []int{200}, `{"attribution":false}`, 1, true, false, nil, nil},
		{"too early, then found", []int{404, 500, 200}, `{"attribution":true,"campaignId":42}`, 3, true, true, ptr(42), nil},
		{"never found: three tries", []int{404, 404, 404, 200}, `{"attribution":false}`, 3, false, false, nil, nil},
		{"bad token is not retried", []int{400, 200}, `{"attribution":false}`, 1, false, false, nil, nil},
		{"developer-mode test data", []int{200}, `{"attribution":true,"campaignId":1234567890,"keywordId":123222}`, 1, false, false, nil, nil},
		{"not JSON", []int{200}, `<html>`, 1, false, false, nil, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			calls := 0
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				b, _ := io.ReadAll(r.Body)
				if r.Method != http.MethodPost || r.Header.Get("Content-Type") != "text/plain" || string(b) != "tok" {
					t.Errorf("sent %s %q %q", r.Method, r.Header.Get("Content-Type"), b)
				}
				w.WriteHeader(c.codes[calls])
				calls++
				_, _ = io.WriteString(w, c.body)
			}))
			defer srv.Close()
			a := appleAds{url: srv.URL, wait: time.Millisecond}
			got, known := a.ask(context.Background(), "tok")
			if calls != c.calls || known != c.known {
				t.Fatalf("calls %d known %v, want %d %v", calls, known, c.calls, c.known)
			}
			if known && (got.FromAd != c.fromAd || !same(got.CampaignID, c.campaign) || !same(got.KeywordID, c.keyword)) {
				t.Fatalf("got %+v", got)
			}
		})
	}
}
