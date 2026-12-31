package api

import (
	"context"
	"database/sql"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/db"
)

// Apple ad attribution. The iPhone app sends the token iOS gives it once, for a new account (GET /api/auth/me ad_source_wanted);
// the server asks Apple and keeps only "came from an Apple ad" with the campaign and keyword numbers. It runs after the answer to
// the app, so nothing Apple does can delay or break a sign-in. No product event, no advertising id, the token is not stored.
// https://developer.apple.com/documentation/adservices/aaattribution/attributiontoken()

// appleTestCampaign is the campaign number in the payload a developer-mode device gets instead of a real one.
const appleTestCampaign = 1234567890

type appleAds struct {
	url  string
	wait time.Duration // between tries: Apple asks for 5 s, three tries
	done func()        // tests: the answer has been handled
}

var appleAdsService = appleAds{url: "https://api-adservices.apple.com/api/v1/", wait: 5 * time.Second}

var appleAdsClient = &http.Client{Timeout: 10 * time.Second}

// ask returns Apple's answer for a token, and whether there was one. 404 (asked too soon) and 500 are tried again, up to three times.
func (a appleAds) ask(ctx context.Context, token string) (db.AdSource, bool) {
	for try := 1; ; try++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.url, strings.NewReader(token))
		if err != nil {
			return db.AdSource{}, false
		}
		req.Header.Set("Content-Type", "text/plain")
		resp, err := appleAdsClient.Do(req)
		status := 0
		if err == nil {
			status = resp.StatusCode
			var body struct {
				Attribution *bool  `json:"attribution"`
				CampaignID  *int64 `json:"campaignId"`
				KeywordID   *int64 `json:"keywordId"`
			}
			derr := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&body)
			_ = resp.Body.Close()
			if status == http.StatusOK {
				if derr != nil || body.Attribution == nil || (body.CampaignID != nil && *body.CampaignID == appleTestCampaign) {
					return db.AdSource{}, false
				}
				if !*body.Attribution {
					return db.AdSource{}, true
				}
				return db.AdSource{FromAd: true, CampaignID: body.CampaignID, KeywordID: body.KeywordID}, true
			}
		}
		if try == 3 || (err == nil && status != http.StatusNotFound && status != http.StatusInternalServerError) {
			slog.Warn("apple ad attribution: no answer", "status", status, "tries", try)
			return db.AdSource{}, false
		}
		select {
		case <-ctx.Done():
			return db.AdSource{}, false
		case <-time.After(a.wait):
		}
	}
}

// handle — POST /api/app/ad-source {"token": "..."}: 204 whether or not the account is one to ask about.
func (a appleAds) handle(d *sql.DB) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		uid, ok := auth.UserFromContext(r.Context())
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		var in struct {
			Token string `json:"token"`
		}
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8<<10)).Decode(&in); err != nil || in.Token == "" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		claimed, err := db.ClaimAdSource(r.Context(), d, uid)
		if err != nil {
			slog.Warn("apple ad attribution: claim", "err", err.Error())
		}
		if claimed {
			ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), time.Minute)
			go func() {
				defer cancel()
				if got, known := a.ask(ctx, in.Token); known {
					if err := db.SaveAdSource(ctx, d, uid, got); err != nil {
						slog.Warn("apple ad attribution: save", "err", err.Error())
					}
				}
				if a.done != nil {
					a.done()
				}
			}()
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
