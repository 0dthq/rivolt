package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/histwin"
	"github.com/apohor/rivolt/internal/ledger"
)

// "Which charger was this?" (design key named_chargers): a person names a fast charger the lists don't know. The names and positions are
// read back only to their owner: nothing else (shared pictures and links, the public list, the planner of anyone else) reads own_chargers,
// and the nearby names offered come from the charger list this server has already downloaded, so no position leaves it.

const ownChargersKey = "named_chargers"

const (
	ownChargerNameMax    = 80
	ownChargerNetworkMax = 40
	ownChargerChoiceM    = 500.0
	// Writes of named chargers, per person: the app's token may send them (app_write_allowlist.go).
	ownChargerWritesPerMin = 30
	listedChoiceM          = 300.0
	// A listed charger this near is taken to be the one used.
	listedSameM       = 100.0
	chargerChoicesMax = 6
)

// chargeDecor adds to charge answers. externalID is "" for a list.
type chargeDecor func(ctx context.Context, externalID string, rows []chargeResponse)

type ownChargerReader interface {
	OwnChargers(context.Context) ([]charges.OwnCharger, error)
	ChargerLinks(context.Context, string) (map[string]charges.ChargerLink, error)
}

// ownChargerNames fills the charger_* fields. A failed read leaves them out: the charges themselves still answer. listed is asked only for
// a single charge's page.
func ownChargerNames(store ownChargerReader, listed listedChargers) chargeDecor {
	return func(ctx context.Context, externalID string, rows []chargeResponse) {
		own, err := store.OwnChargers(ctx)
		if err != nil {
			slog.WarnContext(ctx, "own chargers", "err", err.Error())
			return
		}
		links, err := store.ChargerLinks(ctx, externalID)
		if err != nil {
			slog.WarnContext(ctx, "own charger links", "err", err.Error())
			return
		}
		for i := range rows {
			nameCharge(&rows[i], own, links[rows[i].ID])
			if externalID != "" && (rows[i].ChargerAsk || rows[i].ChargerOffer == "failed") {
				if near := listed(rows[i].Lat, rows[i].Lon); len(near) > 0 && near[0].DistM <= listedSameM {
					if name := cleanText(near[0].Name, ownChargerNameMax); name != "" {
						rows[i].ChargerListed, rows[i].ChargerAsk, rows[i].ChargerOffer = name, false, ""
					}
				}
			}
		}
	}
}

// fastAway: a fast charge away from home with a position, the kind worth a name.
func fastAway(r chargeResponse) bool {
	return r.MaxPowerKW >= charges.OwnChargerMinKW && !atHome(r) && (r.Lat != 0 || r.Lon != 0)
}

func nameCharge(r *chargeResponse, own []charges.OwnCharger, link charges.ChargerLink) {
	if !link.Auto || !atHome(*r) {
		for _, o := range own {
			if o.ID == link.OwnID {
				r.ChargerID, r.ChargerName = o.ID, o.Name
				return
			}
		}
	}
	if !fastAway(*r) {
		return
	}
	// The question only where neither a charger's name nor a network is known. A price typed by hand says neither.
	switch {
	case r.BilledCharger != "":
		r.ChargerOffer = "billed"
	case r.Network != "" || r.BilledVendor != "":
		r.ChargerOffer = "network"
	case ledger.AddedNothing(ledger.FromCharge(r.Charge)):
		// A failed try isn't worth a question, but "this one didn't work" is worth naming by hand: only the quiet link.
		r.ChargerOffer = "failed"
	default:
		r.ChargerSkipped, r.ChargerAsk = link.Skip, !link.Skip
	}
}

type chargerChoice struct {
	OwnID   string  `json:"own_id,omitempty"`
	Name    string  `json:"name"`
	Network string  `json:"network,omitempty"`
	PowerKW float64 `json:"power_kw,omitempty"`
}

// chargerChoices are the names to offer: the person's own nearby first, then what the downloaded list has there.
func chargerChoices(lat, lon float64, own []charges.OwnCharger, listed []chargers.NearPOI) []chargerChoice {
	out := []chargerChoice{}
	seen := map[string]bool{}
	add := func(c chargerChoice) {
		key := strings.ToLower(c.Name)
		if c.Name == "" || seen[key] || len(out) == chargerChoicesMax {
			return
		}
		seen[key] = true
		out = append(out, c)
	}
	for _, o := range own {
		if charges.MetersBetween(lat, lon, o.Lat, o.Lon) <= ownChargerChoiceM {
			add(chargerChoice{OwnID: o.ID, Name: o.Name, Network: o.Network, PowerKW: o.MaxPowerKW})
		}
	}
	for _, p := range listed {
		add(chargerChoice{Name: cleanText(p.Name, ownChargerNameMax), Network: cleanText(dcfcrates.ArchiveNetworkName(p.EVNetwork), ownChargerNetworkMax), PowerKW: p.MaxPowerKW})
	}
	return out
}

// plainNetwork spells a network we know the way prices and the detector do (evgo, ELECTRIFY_AMERICA); another stays as typed.
func plainNetwork(s string) string {
	if n := dcfcrates.MatchNetwork(dcfcrates.StationQuery(s, "")); s != "" && n.Slug != dcfcrates.UnmatchedNetwork.Slug {
		return n.DisplayName
	}
	return s
}

// cleanText trims, drops control characters and cuts to max runes.
func cleanText(s string, max int) string {
	s = strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Bidi_Control, r) {
			return -1
		}
		return r
	}, s))
	if r := []rune(s); len(r) > max {
		return strings.TrimSpace(string(r[:max]))
	}
	return s
}

type ownChargerStore interface {
	ownChargerReader
	GetByExternalID(context.Context, string) (*charges.Charge, error)
	NameCharger(context.Context, string, charges.NameRequest) (string, int, error)
	EarlierUnnamed(context.Context, string, float64, float64) (int, error)
	SkipChargerQuestion(context.Context, string) error
	EditOwnCharger(context.Context, string, string, string) error
	UnfillOwnCharger(context.Context, string) (int, error)
	DeleteOwnCharger(context.Context, string) error
	StoredHostGuess(context.Context, string) (charges.HostGuess, bool, error)
	SaveHostGuess(context.Context, string, charges.HostGuess) error
}

func ownChargerError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, charges.ErrNoCharge), errors.Is(err, charges.ErrNoOwnCharger):
		http.Error(w, err.Error(), http.StatusNotFound)
	case errors.Is(err, charges.ErrNoPosition), errors.Is(err, charges.ErrTooManyChargers):
		http.Error(w, err.Error(), http.StatusUnprocessableEntity)
	default:
		http.Error(w, err.Error(), http.StatusInternalServerError)
	}
}

type listedChargers func(lat, lon float64) []chargers.NearPOI

func handleChargerChoices(store ownChargerStore, listed listedChargers, places hostPlaces) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id := chi.URLParam(r, "id")
		c, err := store.GetByExternalID(r.Context(), id)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		if c == nil {
			http.NotFound(w, r)
			return
		}
		if !histwin.Allows(r.Context(), c.StartedAt) {
			writeOutsideFreeWindow(w, r)
			return
		}
		own, err := store.OwnChargers(r.Context())
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		choices, guess, earlier := []chargerChoice{}, charges.HostGuess{Names: []string{}}, 0
		if c.Lat != 0 || c.Lon != 0 {
			near := listed(c.Lat, c.Lon)
			choices = chargerChoices(c.Lat, c.Lon, own, near)
			// The guess from the places around is only for a charger nobody lists.
			if len(choices) == 0 && c.MaxPowerKW >= charges.OwnChargerMinKW {
				guess = hostGuessFor(r.Context(), store, places, id, c.Lat, c.Lon)
			}
			if earlier, err = store.EarlierUnnamed(r.Context(), id, c.Lat, c.Lon); err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]any{"choices": choices, "guesses": guess.Names, "likely": guess.Likely, "earlier": earlier})
	}
}

// hostGuessFor is the names for one charge: those looked up before, else a short look at the places file, kept when it answered. When it
// does not answer in time there are none and the plain question stays.
func hostGuessFor(ctx context.Context, store ownChargerStore, places hostPlaces, id string, lat, lon float64) charges.HostGuess {
	none := charges.HostGuess{Names: []string{}}
	stored, ok, err := store.StoredHostGuess(ctx, id)
	if err != nil {
		slog.WarnContext(ctx, "host guess", "err", err.Error())
		return none
	}
	if ok {
		return stored
	}
	look, cancel := context.WithTimeout(ctx, hostGuessTimeout)
	defer cancel()
	near, ok := places(look, lat, lon)
	if !ok {
		return none
	}
	g := charges.HostGuess{}
	g.Names, g.Likely = hostGuesses(near)
	if err := store.SaveHostGuess(ctx, id, g); err != nil {
		slog.WarnContext(ctx, "host guess", "err", err.Error())
	}
	return g
}

type ownChargerBody struct {
	OwnID       string `json:"own_id"`
	Name        string `json:"name"`
	Network     string `json:"network"`
	FillEarlier bool   `json:"fill_earlier"`
}

func decodeOwnCharger(w http.ResponseWriter, r *http.Request) (ownChargerBody, bool) {
	var b ownChargerBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&b); err != nil {
		http.Error(w, "bad body", http.StatusBadRequest)
		return b, false
	}
	b.Name = cleanText(b.Name, ownChargerNameMax)
	b.Network = plainNetwork(cleanText(b.Network, ownChargerNetworkMax))
	if b.OwnID == "" && b.Name == "" {
		http.Error(w, "a name is required", http.StatusBadRequest)
		return b, false
	}
	return b, true
}

func handleNameCharger(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		b, ok := decodeOwnCharger(w, r)
		if !ok {
			return
		}
		id, filled, err := store.NameCharger(r.Context(), chi.URLParam(r, "id"), charges.NameRequest{OwnID: b.OwnID, Name: b.Name, Network: b.Network, FillEarlier: b.FillEarlier})
		if err != nil {
			ownChargerError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"charger_id": id, "filled": filled})
	}
}

func handleSkipCharger(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := store.SkipChargerQuestion(r.Context(), chi.URLParam(r, "id")); err != nil {
			ownChargerError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func handleOwnChargers(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		own, err := store.OwnChargers(r.Context())
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"chargers": own})
	}
}

func handleEditOwnCharger(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		b, ok := decodeOwnCharger(w, r)
		if !ok {
			return
		}
		if b.Name == "" {
			http.Error(w, "a name is required", http.StatusBadRequest)
			return
		}
		if err := store.EditOwnCharger(r.Context(), chi.URLParam(r, "id"), b.Name, b.Network); err != nil {
			ownChargerError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func handleUnfillOwnCharger(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		n, err := store.UnfillOwnCharger(r.Context(), chi.URLParam(r, "id"))
		if err != nil {
			ownChargerError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"removed": n})
	}
}

func handleDeleteOwnCharger(store ownChargerStore) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if err := store.DeleteOwnCharger(r.Context(), chi.URLParam(r, "id")); err != nil {
			ownChargerError(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// ownChargerDecor is the charge answers' part of the feature: nothing while the key is off.
func ownChargerDecor(d Deps, st *charges.Store) []chargeDecor {
	if st == nil || !designPreviewOn(d, ownChargersKey) {
		return nil
	}
	return []chargeDecor{ownChargerNames(st, listedAround(d, listedSameM))}
}

// listedAround reads the downloaded charger list near a point, nearest first. No list: nothing.
func listedAround(d Deps, maxM float64) listedChargers {
	return func(lat, lon float64) []chargers.NearPOI {
		if d.ChargersArchive == nil {
			return nil
		}
		near, err := d.ChargersArchive.Within(lat, lon, maxM, chargers.FilterDCFC)
		if err != nil {
			return nil
		}
		return near
	}
}

// mountOwnChargers adds the routes; with the key off each is the router's own 404.
func mountOwnChargers(r chi.Router, d Deps, write func(http.Handler) http.Handler, read ...func(http.Handler) http.Handler) {
	on := requireDesignKeyMW(d, ownChargersKey)
	with := func(h func(ownChargerStore) http.HandlerFunc) http.HandlerFunc {
		return withUser(func(uid uuid.UUID, w http.ResponseWriter, r *http.Request) {
			st := d.Charges.For(uid)
			if st == nil {
				http.Error(w, "charges disabled", http.StatusServiceUnavailable)
				return
			}
			h(st)(w, r)
		})
	}
	listed := listedAround(d, listedChoiceM)
	r.With(on).With(read...).Get("/charges/{id}/charger", with(func(s ownChargerStore) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			handleChargerChoices(s, listed, hostPlacesAround(d.HostPlaces))(w, r)
		}
	}))
	r.With(on, write).Put("/charges/{id}/charger", with(handleNameCharger))
	r.With(on, write).Post("/charges/{id}/charger/skip", with(handleSkipCharger))
	r.With(on).Get("/own-chargers", with(handleOwnChargers))
	r.With(on, write).Patch("/own-chargers/{id}", with(handleEditOwnCharger))
	r.With(on, write).Post("/own-chargers/{id}/unfill", with(handleUnfillOwnCharger))
	r.With(on, write).Delete("/own-chargers/{id}", with(handleDeleteOwnCharger))
}
