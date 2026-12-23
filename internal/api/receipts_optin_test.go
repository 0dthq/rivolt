package api

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/settings"
)

// With no stored choice the receipts opt-in is off, and with the operator
// flag absent the feature is reported unavailable.
func TestRivianReceiptsOptInDefaultsOff(t *testing.T) {
	rec := httptest.NewRecorder()
	handleRivianReceiptsGet(nil, nil)(uuid.New(), rec, httptest.NewRequest("GET", "/api/settings/rivian-receipts", nil))
	var got map[string]bool
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if rec.Code != 200 || got["opt_in"] || got["available"] {
		t.Errorf("status %d body %v", rec.Code, got)
	}
}

// A setting that cannot be read is not shown as "off": the switch would offer to turn on what may be on already.
func TestRivianReceiptsGetSaysWhenTheSettingCannotBeRead(t *testing.T) {
	db := sql.OpenDB(meNoDB{})
	defer func() { _ = db.Close() }()
	rec := httptest.NewRecorder()
	handleRivianReceiptsGet(nil, settings.NewFactory(db))(uuid.New(), rec, httptest.NewRequest("GET", "/api/settings/rivian-receipts", nil))
	if rec.Code != 503 {
		t.Errorf("status %d body %s", rec.Code, rec.Body.String())
	}
}
