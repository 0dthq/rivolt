package api

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/charges"
)

type fakeAll struct {
	calls   int
	refused []string
}

func (f *fakeAll) ConfirmAll(context.Context, []charges.Shown) (string, []string, error) {
	f.calls++
	if f.refused != nil {
		return "", f.refused, nil
	}
	return "batch-1", nil, nil
}

func (f *fakeAll) UndoConfirmAll(context.Context, string) (int64, int64, error) { return 2, 1, nil }

func TestConfirmAllCharges(t *testing.T) {
	many := `{"id":"x","price_per_kwh":1}`
	for i := range charges.MaxConfirmAll {
		many += fmt.Sprintf(`,{"id":"c%d","price_per_kwh":1}`, i)
	}
	one := `{"id":"a","price_per_kwh":0.4}`
	for _, tc := range []struct {
		name, body string
		refused    []string
		want       int
		calls      int
	}{
		{"confirm", `{"charges":[` + one + `]}`, nil, http.StatusOK, 1},
		{"refused", `{"charges":[` + one + `]}`, []string{"a"}, http.StatusConflict, 1},
		{"none", `{"charges":[]}`, nil, http.StatusBadRequest, 0},
		{"no price shown", `{"charges":[{"id":"a"}]}`, nil, http.StatusBadRequest, 0},
		{"twice the same", `{"charges":[` + one + `,` + one + `]}`, nil, http.StatusBadRequest, 0},
		{"too many", `{"charges":[` + many + `]}`, nil, http.StatusBadRequest, 0},
	} {
		f := &fakeAll{refused: tc.refused}
		w := httptest.NewRecorder()
		handleConfirmAllCharges(f)(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(tc.body)))
		if w.Code != tc.want || f.calls != tc.calls {
			t.Errorf("%s: %d, %d calls (%s)", tc.name, w.Code, f.calls, w.Body.String())
		}
	}
	w := httptest.NewRecorder()
	handleUndoConfirmAllCharges(&fakeAll{})(w, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(`{"batch":"3f0c1a52-9a5e-4a0e-8d0a-0f6f3b0f9a11"}`)))
	if w.Code != http.StatusOK || strings.TrimSpace(w.Body.String()) != `{"left":1,"undone":2}` {
		t.Errorf("undo: %d %s", w.Code, w.Body.String())
	}
}
