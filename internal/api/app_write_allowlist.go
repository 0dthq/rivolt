package api

import (
	"log/slog"
	"net/http"
	"path"
	"regexp"
	"strings"

	"github.com/google/uuid"

	"github.com/apohor/rivolt/internal/auth"
	"github.com/apohor/rivolt/internal/ledger"
	"github.com/apohor/rivolt/internal/sessions"
)

// An iPhone app session (a bearer token, sessions.KindApp) is meant to read, and to
// do a handful of things of its own. Until this, a token passed every write route the
// browser cookie does (change settings, delete charges, restore a backup, delete the
// account...). So the app may now send a mutating request only to the routes below,
// and anything else is a 403 before the router sees it. Today's app actions, nothing
// else; a new app write (the charging rates, for one) is added here in its own PR.
//
// The match is on the method and the exact path as received (the router sees the same
// path; a trailing slash or other spelling is not on the list). GET, HEAD and OPTIONS
// are not writes and pass.
var appWrites = map[string]bool{
	"POST /api/auth/logout": true, // sign out (revokes this token)
	// Ask for a step-up: a link to a new sign-in that confirms one action (stepup.go). By itself it changes nothing and gives the token nothing:
	// the code goes to the app's own callback, and only after that sign-in, as this account. 5 in 10 minutes per app session.
	"POST /api/auth/app/stepup": true,
	// Accepting the current Terms in the app (owner, Dec 11: no trip to the browser). The same handler and rule as the web's
	// "I agree": only the current version is recorded, for the token's own account, and it is idempotent; the gate keeps it open
	// (termsGateExempt). What this adds: a leaked app token can accept for the person (after a Terms version bump, or while they
	// decline) and so read their data again through that token. A leaked web cookie could already do the same.
	"POST /api/terms/accept": true,
	// Also allowed, by pattern (appSessionRevokePath): DELETE /api/auth/sessions/{uuid}, to sign one device out from the phone.
	// Only with a step-up (stepUpRoutes), never here: POST /api/auth/sessions/revoke-others, which from a leaked phone token would sign
	// the owner out everywhere at once and leave the attacker's session as the last one standing.

	// Add a passkey on the phone. The account password is asked again, as on the web, with a failure count of the app's own
	// (passkeys.go), so a token alone adds nothing; the finish is taken only from the app session that began it, and the account is
	// emailed. Removing one takes a step-up. Renaming goes by pattern: PATCH /api/auth/passkeys/{uuid} (appWriteAllowed).
	"POST /api/auth/passkeys/register/begin":  true,
	"POST /api/auth/passkeys/register/finish": true,
	"POST /api/push/apns/register":            true, // notifications
	"POST /api/push/apns/unregister":          true,
	"POST /api/push/apns/preferences":         true,
	"POST /api/push/apns/test":                true,
	"POST /api/push/apns/activity":            true, // charging Live Activity
	"POST /api/push/apns/activity/end":        true,
	"POST /api/push/apns/activity/test":       true,
	"POST /api/milestones/dismiss":            true, // hide a milestone card
	"POST /api/notices/dismiss":               true, // hide the Pro launch notice banner (idempotent; the notice stays in Settings)
	// Apple's ad token for an account just made in the app (ad_source.go): acts once, only within a day of sign-up, only on the
	// token's own account. What a leaked app token could do in that day: record a wrong ad source for it.
	"POST /api/app/ad-source":             true,
	"POST /api/billing/apple/transaction": true, // the app reports its StoreKit purchase (internal/applebill); the transaction is verified and must carry the account's token
	"PATCH /api/settings/charging":        true, // the home rate, merged field by field (settings_charging.go)
	"PATCH /api/settings/units":           true, // mi/km and °C/°F, one setting for web and app (settings_units.go)
	"PUT /api/settings/primary-vehicle":   true, // which vehicle a free account shows (Pro 19): a free setting, 404 if not the account's own; nothing is deleted or hidden
	// The rest of Settings → Charging and the planner defaults on the iPhone (owner go, Oct 26). Each replaces one setting of the
	// account's own and nothing else: no stored charge, price or statement is rewritten (a price book only prices future sessions
	// and the planner's estimates), a leaked token can at worst set wrong numbers that the next write undoes, and each write is
	// audited by group and field name (logSettingsWrite) and limited to 30 a minute per user. Not here, on purpose: the full
	// PUT /api/settings/charging and the planner favorites. (One
	// charge's price is the app's since Dec 22, by pattern: see appChargePricingPath.) The flat-rate switch is the app's too (DA, Oct 26), through its own route only: the PATCH still refuses it.
	"PUT /api/settings/charging/offpeak":         true, // the off-peak schedule: windows of the week with their own rate
	"PUT /api/settings/charging/flat-rate":       true, // "my rate is flat": stops the off-peak estimates (a bool; nothing stored is re-priced)
	"PUT /api/settings/charging/networks":        true, // the fast-charging price book (replaced wholesale)
	"POST /api/settings/charging/networks/reset": true, // back to the seeded defaults
	"PUT /api/settings/planner":                  true, // drive mode and the Tesla adapter defaults (404 while the planner flag is off)
	// "Price earlier sessions at this rate" on the phone's networks screen (owner, Dec 22: the app does not send the person to the web
	// for this), and its Undo. The rate is the account's own saved one, never in the body, and only sessions with a public-price estimate,
	// an estimate at the account's earlier rate (when asked for) or no price at that network are touched: never a price the person
	// entered, a Rivian bill, a receipt or a charge still in progress (charges.Store.ApplyNetworkRate). What a leaked token can do: save a
	// wrong rate and price those sessions at it, which Undo or the next write puts right. Audited, 30 a minute per user.
	"POST /api/charges/apply-rate":      true,
	"POST /api/charges/apply-rate/undo": true,
	// The monthly statement email (owner, Dec 22): on or off and its time zone. The mail goes only to the account's own address, which this
	// cannot change; an admin viewing as the user is refused. The worst a leaked token can do is turn that mail on or off.
	"PUT /api/settings/statement-email": true,
	// The plug-in reminder's level and time, and the phone's time zone, without which neither it nor milestones are ever sent. And the weekly recap
	// email, the trip recap and the month an R2 is expected (owner, Dec 23: these work inside the app too). Mail goes only to the account's own address, which
	// this cannot change; an admin viewing as the user is refused. The worst a leaked token can do is turn the person's own messages on or off, move the
	// reminder, or change or delete that month.
	"PUT /api/settings/engagement": true,
	// Three switches (owner, Dec 23): the welcome and setup emails, the emails before the Rivian connection expires (404 where none are sent) and the
	// outside temperature, which looks the weather up at the truck's rounded place. The worst a leaked token can do is turn them on or off: the mail
	// goes only to the account's own address, and the email about a connection that has already failed is sent whatever they say.
	"PUT /api/settings/onboarding-email":    true,
	"PUT /api/settings/rivian-expiry-email": true,
	"PUT /api/settings/ambient-temp":        true,
	// Rivian charging receipts, the fourth switch (10 a minute per user). On reads the account's own bills from Rivian into this account; off deletes
	// what was stored, so the app's token alone is refused that (confirmReceiptsOff takes a step-up).
	"PUT /api/settings/rivian-receipts": true,
	// Saved trips (DA-approved Oct 25): save a new one. Update, link, unlink and, since Dec 22, delete go by pattern
	// (appSavedTripPath). Capped per account and per trip (trips.MaxPerUser, savedTripMaxBytes), and limited to 30 writes a minute.
	"POST /api/trips/saved": true,

	// "Check again" on "No vehicles on this Rivian account yet": asks Rivian for the account's vehicles now, one
	// call per tap (the web's Settings button). The worst a leaked token can do is ask Rivian again, 6 a minute per user (api.go).
	"POST /api/settings/rivian/refresh-vehicles": true,

	// Connect a Rivian account, or sign in to it again. The handlers (rivian_link.go) refuse the app any account but the one last connected or a
	// first one, unless a step-up for that account's email was spent; the tries are limited apart from the web's; the account is emailed.
	// Disconnect (/logout) takes a step-up (stepUpRoutes), never here.
	"POST /api/settings/rivian/login": true,
	"POST /api/settings/rivian/mfa":   true,

	// Home location (Essential Settings on iPhone, DA-approved Oct 25): set, clear, restore and the address search. The worst a
	// leaked token can do is move "home", which relabels and re-prices new charges and is undone by restore; it cannot read more
	// than the app's GET already does. Audited by field names, limited per user, and the account is emailed when the app sets it.
	"PUT /api/settings/home-location":          true,
	"POST /api/settings/home-location/restore": true,
	"POST /api/settings/home-location/search":  true,
	// The setup sheet's "is this your home?" line: the place name and state at a point the app sends, Photon only. Computes and stores
	// nothing; the point is in the body, never echoed or logged. The worst a leaked token can do is ask the geocoder (home-search limit).
	"POST /api/settings/home-location/place": true,
	"POST /api/maps/valhalla/route":          true, // routing for the map: computed, nothing stored
	// The trip planner on the iPhone (DA-approved Oct 25): four POSTs that compute and store nothing. Plans count against the same
	// per-user hourly planner quota as the web (planleg), the two archive queries have their own per-minute limiters, and
	// plan/advice (the LLM) stays off the list. The worst a leaked token can do is spend that hour's quota.
	"POST /api/trips/plan":                 true,
	"POST /api/trips/plan-multiday":        true,
	"POST /api/trips/overnight-candidates": true,
	"POST /api/maps/chargers-along":        true,
	"POST /api/maps/corridor-layers":       true, // the planner map's charger, hotel and campground layers: an archive query, nothing stored
	"POST /api/trips/zones":                true, // the time zone at the points of a trip: looked up offline, stored nowhere
	"POST /api/trips/what-if":              true, // the planner's preview of an edit: computed from our routing, stored nowhere, no Rivian call
	"POST /api/maps/valhalla/trace_route":  true,
}

// sessionsPrefix is where a single sign-in is addressed: DELETE /api/auth/sessions/{id}.
const sessionsPrefix = "/api/auth/sessions/"

// appSessionRevokePath reports whether p is exactly /api/auth/sessions/{id} with {id} a canonical (lower-case, hyphenated)
// UUID. The phone may sign one device out (a lost browser) by id; "revoke-others", the list path, a non-UUID and any other
// spelling are not this. The sessions API only ever revokes the caller's own sessions (another user's id reads as 404), and
// it refuses a viewing-as admin.
func appSessionRevokePath(p string) bool {
	id, ok := strings.CutPrefix(p, sessionsPrefix)
	if !ok {
		return false
	}
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id
}

// appSavedTripPath reports whether the request is one of the saved-trip writes the phone may send by id: PUT /api/trips/saved/{id},
// POST /api/trips/saved/{id}/link, /unlink and /receipt (the share card's rows; it writes nothing), with {id} a canonical (lower-case, hyphenated) UUID.
// And PUT /api/trips/saved/{id}/next-stop, the trip's "Enough to drive on" switch: the worst a leaked token can do is turn that one notification
// on or off for the account's own saved trip.
// And DELETE /api/trips/saved/{id}, web-only until the owner asked on Dec 22 for everything to work inside the app: one of the caller's own trips, by its
// exact id, with no undo. A leaked token could so delete every saved trip (at most trips.MaxPerUser) within minutes, at 30 a minute; it could
// already overwrite them all.
func appSavedTripPath(method, p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/trips/saved/")
	if !ok {
		return false
	}
	id, action, hasAction := strings.Cut(rest, "/")
	u, err := uuid.Parse(id)
	if err != nil || u.String() != id {
		return false
	}
	switch {
	case !hasAction:
		return method == http.MethodPut || method == http.MethodDelete
	case method == http.MethodPut:
		return action == "next-stop"
	case method == http.MethodPost:
		return action == "link" || action == "unlink" || action == "receipt"
	}
	return false
}

// tripSharesPrefix is where one public trip link is turned off: DELETE /api/trips/shares/{id}.
const tripSharesPrefix = "/api/trips/shares/"

// appTripShareRevokePath reports whether p is exactly /api/trips/shares/{id} with {id} a canonical (lower-case, hyphenated) UUID. The
// paused view on the iPhone lists the account's live trip links and turns one off (the Pro-only model: a paused account must still be able
// to stop sharing). Revoking only ever narrows what is public: it sets revoked_at once, on the caller's own link (another user's id is a
// 404, tripshare.Store.Revoke), deletes nothing, and the trip itself stays. The worst a leaked token can do is turn the owner's links off,
// which they can share again on the web. Limited like the web's share writes (shareWrite in api.go).
func appTripShareRevokePath(p string) bool {
	id, ok := strings.CutPrefix(p, tripSharesPrefix)
	if !ok {
		return false
	}
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id
}

// appTripNamePath reports whether p is exactly /api/ledger/trips/{id}/name with {id} a road trip's id: "trip_" and the id of its first drive, or
// "own_" and a canonical (lower-case, hyphenated) UUID. The whole trip page on the iPhone renames a trip as the web page does (design key
// whole_trip). It is a label of the caller's own trip (another user's id is a 404) that only the account sees unless the person shares it with the
// name on. The worst a leaked token can do is change or remove those names, 30 a minute per user (api.go); the old name is not kept, and can be
// typed in again. Changing which drives and charges an own trip has, and deleting it, are appOwnTripPath.
func appTripNamePath(p string) bool {
	rest, ok := strings.CutPrefix(p, "/api/ledger/trips/")
	if !ok {
		return false
	}
	id, ok := strings.CutSuffix(rest, "/name")
	if !ok || len(id) > 128 {
		return false
	}
	if own, isOwn := strings.CutPrefix(id, ledger.OwnTripPrefix); isOwn {
		u, err := uuid.Parse(own)
		return err == nil && u.String() == own
	}
	return foundTripIDRe.MatchString(id)
}

// appOwnTripPath reports whether the request puts together, changes or deletes a road trip of the person's own, as the web's trip picker does (design
// key own_trips, 404 while it is off): POST exactly /api/ledger/trips, or PUT or DELETE exactly /api/ledger/trips/own_{uuid}, canonical (lower-case,
// hyphenated). A trip Rivolt found has nothing stored and is never one of these. Only the grouping and its title are written or removed, no drive or
// charge, and another user's id is a 404. The worst a leaked token can do is make up, change or delete those groupings, 30 a minute per user (api.go);
// a deleted one is only in a backup, and can be put together again only while its drives and charges are all in the history the account sees. The app
// asks before it deletes one. Saved trips have the same exposure (appSavedTripPath).
func appOwnTripPath(method, p string) bool {
	const trips = "/api/ledger/trips"
	if p == trips {
		return method == http.MethodPost
	}
	id, ok := strings.CutPrefix(p, trips+"/"+ledger.OwnTripPrefix)
	if !ok || method != http.MethodPut && method != http.MethodDelete {
		return false
	}
	u, err := uuid.Parse(id)
	return err == nil && u.String() == id
}

// foundTripIDRe is the id of a road trip Rivolt found: "trip_" and a drive id (letters, digits, dash, underscore, dot and colon; never a slash).
var foundTripIDRe = regexp.MustCompile(`^trip_[A-Za-z0-9][A-Za-z0-9:._-]*$`)

// vehicleProfileSuffix ends PUT /api/vehicles/{id}/profile: the truck's tire, wheel and load profile, which only feeds the
// efficiency and planner calculations. vehicleLeaseSuffix ends PUT and DELETE /api/vehicles/{id}/lease.
const (
	vehiclesPrefix       = "/api/vehicles/"
	vehicleProfileSuffix = "/profile"
	vehicleLeaseSuffix   = "/lease"
)

// appVehicleProfilePath reports whether p is exactly /api/vehicles/{id}/profile with {id} the gateway's vehicle id shape (letters,
// digits, dot, dash, underscore; 1 to 64 characters). Whose vehicle it is stays the ownership middleware's decision: another
// user's id is a 404.
func appVehicleProfilePath(p string) bool { return appVehiclePath(p, vehicleProfileSuffix) }

// appVehicleLeasePath reports whether the request saves or removes one vehicle's lease terms: PUT or DELETE exactly
// /api/vehicles/{id}/lease (owner, Dec 22: added and edited in the app, not on the web). Six numbers and dates the person typed, which
// only feed the Lease card; no recorded data changes. The worst a leaked token can do is replace or remove them, and they can be typed in
// again. Whose vehicle it is stays the ownership middleware's decision (another user's id is a 404). Audited, 30 a minute per user.
func appVehicleLeasePath(method, p string) bool {
	return (method == http.MethodPut || method == http.MethodDelete) && appVehiclePath(p, vehicleLeaseSuffix)
}

// appVehiclePath reports whether p is exactly /api/vehicles/{id}<suffix> with {id} the gateway's vehicle id shape.
func appVehiclePath(p, suffix string) bool {
	rest, ok := strings.CutPrefix(p, vehiclesPrefix)
	if !ok {
		return false
	}
	id, ok := strings.CutSuffix(rest, suffix)
	if !ok || id == "" || len(id) > 64 {
		return false
	}
	for _, c := range id {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_', c == '.':
		default:
			return false
		}
	}
	return id != "." && id != ".."
}

// chargeSubPath splits /api/charges/{id}/{tail} with {id} one charge id: 1 to 128 of letters, digits, dash, underscore, dot and colon (a
// Rivian, imported or demo id; never a slash, so no other route and no traversal). Whose charge it is stays the store's decision (scoped by
// user, another user's id is a 404).
func chargeSubPath(p string) (tail string, ok bool) {
	rest, ok := strings.CutPrefix(p, "/api/charges/")
	if !ok {
		return "", false
	}
	id, tail, found := strings.Cut(rest, "/")
	if !found || id == "" || len(id) > 128 || id == "." || id == ".." {
		return "", false
	}
	for _, c := range id {
		switch {
		case c >= 'a' && c <= 'z', c >= 'A' && c <= 'Z', c >= '0' && c <= '9', c == '-', c == '_', c == '.', c == ':':
		default:
			return "", false
		}
	}
	return tail, true
}

// chargePricingPath reports whether p is exactly /api/charges/{id}/pricing (confirm=false) or /api/charges/{id}/pricing/confirm
// or .../unconfirm (confirm=true: both only flip the estimate's verify state), with {id} as chargeSubPath takes it.
func chargePricingPath(p string) (confirm, ok bool) {
	switch tail, _ := chargeSubPath(p); tail {
	case "pricing":
		return false, true
	case "pricing/confirm", "pricing/unconfirm":
		return true, true
	}
	return false, false
}

// appOwnChargerPath reports whether the request is one of the web's writes for fast chargers the person named (design key named_chargers,
// 404 while it is off): PUT /api/charges/{id}/charger, POST .../charger/skip, and PATCH, DELETE or POST .../unfill on
// /api/own-chargers/{uuid}, canonical (lower-case, hyphenated). The caller's own only (another user's id is a 404), 30 a minute. What a
// leaked token can do: add, rename or delete the names and choose which charges carry them; skip the question on a charge (undone only by
// naming it); and, when a name has a network, put that network on a charge that had none (or what naming put there) and close or reopen its
// "which network?" question. No price, energy or drive on a stored charge is changed, but a network set this way can decide how later fast
// charges at that spot are priced (NearestVerifiedNetwork). A deleted name is only in a backup.
func appOwnChargerPath(method, p string) bool {
	if tail, ok := chargeSubPath(p); ok {
		return method == http.MethodPut && tail == "charger" || method == http.MethodPost && tail == "charger/skip"
	}
	rest, ok := strings.CutPrefix(p, "/api/own-chargers/")
	if !ok {
		return false
	}
	id, action, hasAction := strings.Cut(rest, "/")
	u, err := uuid.Parse(id)
	if err != nil || u.String() != id {
		return false
	}
	if hasAction {
		return method == http.MethodPost && action == "unfill"
	}
	return method == http.MethodPatch || method == http.MethodDelete
}

// appChargePricingPath: the phone may set or clear one charge's price (PATCH .../pricing: a per-kWh rate, a total paid, free, or a
// network's rate) and confirm its auto-detected network (POST .../pricing/confirm, undone by .../unconfirm). Owner, Dec 22: the app does not send the person to
// the web for this. Both change only that one charge of the caller's own (another user's id is a 404), delete nothing, and are what the
// web sends; a charge still in progress is refused (409). What a leaked token can do: re-price the account's charges one request at a
// time, which changes the Money and drive-cost figures. A new price can be set again, but a price saved over a Rivian-billed or
// auto-detected one replaces its source and estimate and is not restored by pricing again (charges.Store.UpdatePricing). There is no
// limit beyond what the router already applies to writes; the web cookie has the same exposure.
func appChargePricingPath(method, p string) bool {
	confirm, ok := chargePricingPath(p)
	if !ok {
		return false
	}
	if confirm {
		return method == http.MethodPost
	}
	return method == http.MethodPatch
}

// appWriteAllowed is the whole list: the exact routes in appWrites, signing one device out by its id, turning one trip link off by its
// id, a vehicle's profile, a vehicle's lease terms, a saved trip by its id, a road trip's name, the person's own road trips, one charge's price
// and the fast chargers the person named.
func appWriteAllowed(method, p string) bool {
	return appWrites[method+" "+p] ||
		(method == http.MethodDelete && appSessionRevokePath(p)) ||
		// Rename one of the account's own passkeys (another account's id is a 404): a label, nothing about who can sign in. The worst a leaked token
		// can do is mislabel them; removing one still takes a step-up.
		(method == http.MethodPatch && appPasskeyPath(p)) ||
		(method == http.MethodDelete && appTripShareRevokePath(p)) ||
		(method == http.MethodPut && appVehicleProfilePath(p)) ||
		appVehicleLeasePath(method, p) ||
		appSavedTripPath(method, p) ||
		(method == http.MethodPut && appTripNamePath(p)) ||
		appOwnTripPath(method, p) ||
		appChargePricingPath(method, p) ||
		appOwnChargerPath(method, p)
}

// appWriteDenied is the text of the refusal; tests look for it.
const appWriteDenied = "this action is not available from the iPhone app"

// errorBody is the plain error answer: {"error": "..."}. The refusals that the clients read are pinned by fixtures
// (contract_test.go).
type errorBody struct {
	Error string `json:"error"`
}

// appReadDenied reports whether a GET is one an app session may not make: the three
// reads that are not plain reads. The app never calls them, and a leaked phone token
// should not be able to wake the truck (state/{id}/fresh forces a read from Rivian) or pull
// the whole account in one request (data/backup, export). The path is cleaned first, so
// a trailing slash or a doubled one is the same route; the router is case-sensitive, so
// another case is a 404, not a bypass.
func appReadDenied(p string) bool {
	p = path.Clean("/" + p)
	switch p {
	case "/api/data/backup", "/api/export":
		return true
	}
	seg := strings.Split(strings.TrimPrefix(p, "/"), "/")
	return len(seg) == 4 && seg[0] == "api" && seg[1] == "state" && seg[3] == "fresh"
}

// appWriteAllowlistMW is appWriteAllowlist without step-up: every action that needs one is refused.
func appWriteAllowlistMW(next http.Handler) http.Handler { return appWriteAllowlist(nil)(next) }

// appWriteAllowlist keeps an app session to the list: a mutating request is refused
// unless it is on appWrites, or is one of stepUpRoutes and brings a code that gate spends,
// and a GET or HEAD is refused if it is one of the reads
// appReadDenied names. It runs after authentication has resolved the session.
func appWriteAllowlist(gate *stepUpGate) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler { return gate.allowlist(next) }
}

func (g *stepUpGate) allowlist(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ref, signedIn := auth.SessionFromContext(r.Context())
		app := signedIn && ref.Kind == sessions.KindApp
		switch r.Method {
		case http.MethodGet, http.MethodHead:
			if app && appReadDenied(r.URL.Path) {
				slog.WarnContext(r.Context(), "app session read refused", "method", r.Method, "path", r.URL.Path)
				writeJSON(w, http.StatusForbidden, errorBody{Error: appWriteDenied})
				return
			}
			next.ServeHTTP(w, r)
			return
		case http.MethodOptions:
			next.ServeHTTP(w, r)
			return
		}
		if !app {
			next.ServeHTTP(w, r)
			return
		}
		// The list reads the decoded path and the router the encoded one: with a slash written as %2F the two could name different routes.
		// No route the app writes to has one in it.
		encodedSlash := strings.Contains(strings.ToLower(r.URL.EscapedPath()), "%2f")
		if rt := stepUpRouteFor(r.Method, r.URL.Path); rt != nil && g != nil && !encodedSlash {
			g.serve(w, r, rt, next)
			return
		} else if rt == nil && !encodedSlash && !stepUpOnly(r.Method, r.URL.Path) && appWriteAllowed(r.Method, r.URL.Path) {
			next.ServeHTTP(w, r)
			return
		}
		slog.WarnContext(r.Context(), "app session write refused", "method", r.Method, "path", r.URL.Path)
		writeJSON(w, http.StatusForbidden, errorBody{Error: appWriteDenied})
	})
}
