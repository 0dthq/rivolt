package rivian

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
)

// Rivian's service data, for the service tracker (flag service_tracker): open requests, visits, the estimate total, warranty and maintenance
// due. READS ONLY: serviceReads is the whole list of what this file can send, and callService refuses any other name, so a booking, a change,
// a cancel, an upload or a message has no path out (TestServiceClientOnlyReads). The documents are our own and ask only for what is shown:
// no address, no message, no invoice, no signing link and no payment field. Do not add a field without the privacy review.
//
// Whether Rivian answers these for every account isn't known, so each part stands alone: one that is refused or fails says so and the rest go
// on. None of them can mark the account as needing a new sign-in, move the shared breaker or take its probe (withServiceRead).
const (
	opServiceAccount     = "getUserInfo"
	opServiceRequests    = "GetActiveRequests"
	opServiceVisits      = "getAppointments"
	opServiceEstimate    = "QueryByWorkOrderId"
	opServiceWarranty    = "warrantyPolicyFromSAP"
	opServiceMaintenance = "VehiclesAndEnrollments"
	serviceTTL           = 10 * time.Minute // an answer is reused this long when the page is opened again
	serviceRefreshGap    = 30 * time.Second // and this long even when the user taps Refresh
	// serviceApp*: what the app (3.18.0, build 5066) puts in the headers the vehicle service gateway gets (3.18.0, build 5066).
	serviceAppVersion     = "3.18.0-5066"
	serviceAppAccept      = "multipart/mixed;deferSpec=20220824, application/graphql-response+json, application/json"
	serviceAppUserAgent   = "okhttp/4.12.0"
	maxServiceEstimates   = 3
	maxServiceItems       = 50
	maxServiceTextLen     = 200
	maxServiceMemoEntries = 16
)

// Time limits of the reads. Variables so a test can shorten them. The app allows its vehicle service gateway 60 s; we can't: all reads
// together must end under the 20 s of the forward kind (forward.KindServiceInfo), with room for the reply to travel.
var (
	serviceCallTimeout        = 5 * time.Second  // a read on the general gateway
	serviceVehicleCallTimeout = 12 * time.Second // a read on the vehicle service gateway
	serviceReadTimeout        = 17 * time.Second // all of them
)

// DefaultVehicleServiceEndpoint is Rivian's vehicle service gateway: where its own app sends the requests, visits, estimate and warranty reads.
// The general gateway answers those with HTTP 400.
const DefaultVehicleServiceEndpoint = "https://rivian.com/api/vs/gql-gateway"

// vehicleServiceEndpoint keeps a client whose endpoint was replaced (a fake server) off the real address.
func (c *LiveClient) vehicleServiceEndpoint() string {
	if c.endpoint != "" && c.endpoint != DefaultEndpoint {
		return c.endpoint
	}
	return DefaultVehicleServiceEndpoint
}

// serviceHost is a gateway the reads go to.
type serviceHost struct {
	url   func(*LiveClient) string
	limit *time.Duration
	// appHeaders: send what the app's client for this gateway sends and nothing of the other gateway's (vehicleServiceHeaders).
	appHeaders bool
}

var (
	generalHost = serviceHost{(*LiveClient).receiptsEndpoint, &serviceCallTimeout, false}
	vehicleHost = serviceHost{(*LiveClient).vehicleServiceEndpoint, &serviceVehicleCallTimeout, true}
)

// vehicleServiceHeaders are the headers of the app's vehicle service client: dc-cid (a new one each request), u-sess and the apollographql
// name and version, with Apollo's Accept for a query and OkHttp's User-Agent. It sends no a-sess, no csrf-token and no Accept-Language there.
func (c *LiveClient) vehicleServiceHeaders(h http.Header) {
	h.Set("Content-Type", "application/json")
	h.Set("Accept", serviceAppAccept)
	h.Set("User-Agent", serviceAppUserAgent)
	h.Set("apollographql-client-name", c.clientName)
	h.Set("apollographql-client-version", serviceAppVersion)
	h.Set("dc-cid", "m-android-"+uuid.NewString())
}

// serviceRead is one read: where it is sent and what it asks. The entries below name no fields, so one without a gateway doesn't compile.
type serviceRead struct {
	on  serviceHost
	doc string
}

var serviceReads = map[string]serviceRead{
	// email and roles are fields the app asks for (CurrentUserForLogin and VehiclesAndEnrollments, 3.18.0); serviceAccountPlain is the read without
	// them, for when they are refused.
	opServiceAccount: {generalHost, `query getUserInfo { currentUser { id email vehicles { id vin roles } } }`},
	opServiceRequests: {vehicleHost, `query GetActiveRequests($input: ConsumerServiceRequestsInput!) {
  consumerServiceRequests(input: $input) {
    result { title createdAt status interpretations { ... on SRInterpretations { isAwaitingReview isScheduled isWorkStarted isConcluded isCustomerVisible } } }
  }
}`},
	opServiceVisits: {vehicleHost, `query getAppointments($rivianId: String!) {
  workOrders: queryByRivianId(id: $rivianId) {
    id workOrderType status subStatus completedAt appointmentStartAtIso appointmentEndAtIso
    vehicle { id }
    interpretations { ... on WOInterpretations { isAwaitingAuthorization isBeingWorkedOn isCustomerVisible isEstimateApproved isHandedOver isReadyForHandover } }
    technicianAppointment { visitStartAtIso visitEndAtIso location { name locationDisplayName } }
  }
}`},
	opServiceEstimate: {vehicleHost, `query QueryByWorkOrderId($workOrderId: String!) {
  queryByWorkOrderId(id: $workOrderId) { orderDetails { currency total } }
}`},
	opServiceWarranty: {vehicleHost, `query warrantyPolicyFromSAP($vin: String!) {
  warrantyPolicyFromSAP(vin: $vin) {
    warrantyPolicies { warrantyTypeName warrantyPolicyStatus coverageEndDate coverageDistance distanceUnitOfMeasure }
  }
}`},
	opServiceMaintenance: {generalHost, `query VehiclesAndEnrollments {
  currentUser { vehicles { id vehicle { maintenanceSchedule { sections {
    items { description isDue }
  } } } } }
}`},
}

// States of one part of ServiceInfo.
const (
	ServiceOK      = "ok"
	ServiceRefused = "refused" // Rivian answered that this account may not see it, or gave nothing
	ServiceFailed  = "failed"  // no usable answer this time
)

// ServiceInfo is what Rivian returned about service for one vehicle. It is held in memory for serviceTTL and never stored.
type ServiceInfo struct {
	// AccountEmail is the Rivian account that was read, as Rivian names it: for its own user, never logged.
	AccountEmail string `json:"account_email,omitempty"`
	// AccountRole is that account's role on the truck as a fixed word (roleWord), so the page can say why a driver may see no visits.
	AccountRole      string               `json:"account_role,omitempty"`
	FetchedAt        time.Time            `json:"fetched_at"`
	RequestsState    string               `json:"requests_state"`
	Requests         []ServiceRequest     `json:"requests"`
	VisitsState      string               `json:"visits_state"`
	Visits           []ServiceVisit       `json:"visits"`
	WarrantyState    string               `json:"warranty_state"`
	Warranty         []ServiceWarranty    `json:"warranty"`
	MaintenanceState string               `json:"maintenance_state"`
	Maintenance      []ServiceMaintenance `json:"maintenance"`
	// Kept: the parts that failed this time and still show an earlier answer, with when that one was read.
	Kept map[string]time.Time `json:"kept,omitempty"`
	// Problems is one line per part that didn't answer, for the log: the operation, error class, HTTP status and GraphQL error code, nothing else
	// Rivian sent. The handler logs it and doesn't serve it.
	Problems []string `json:"problems,omitempty"`
}

// ServiceRequest is an open request.
type ServiceRequest struct {
	Title     string     `json:"title"`
	CreatedAt *time.Time `json:"created_at"`
	Status    string     `json:"status"` // awaiting_review | scheduled | in_progress | on_hold | draft | "" (not said)
}

// ServiceVisit is an appointment or a visit that is over.
type ServiceVisit struct {
	Kind        string     `json:"kind"` // service_center | mobile | ""
	StartsAt    *time.Time `json:"starts_at"`
	EndsAt      *time.Time `json:"ends_at"`
	CompletedAt *time.Time `json:"completed_at"`
	Location    string     `json:"location"`
	Status      string     `json:"status"` // draft | scheduled | confirmed | awaiting_approval | in_progress | ready | done | ""
	// EstimateState is "" for a visit whose estimate wasn't asked for. EstimateTotal is nil when Rivian has none.
	EstimateState string   `json:"estimate_state,omitempty"`
	EstimateTotal *float64 `json:"estimate_total"`
	Currency      string   `json:"currency,omitempty"`

	id string
}

// ServiceWarranty is one warranty and where it ends.
type ServiceWarranty struct {
	Name   string   `json:"name"`
	Active *bool    `json:"active"` // nil: Rivian's word for it isn't one we know
	EndsOn string   `json:"ends_on,omitempty"`
	Miles  *float64 `json:"miles"` // the odometer it ends at
}

// ServiceMaintenance is an item that is due.
type ServiceMaintenance struct {
	Description string `json:"description"`
}

// serviceCounts is how many of the account's requests and visits Rivian returned, how many are listed, and why the rest were left out.
// Numbers only: it goes to the log.
type serviceCounts struct{ got, shown, closed, cancelled, notVisible, otherVehicle int }

// logServiceCounts writes one line per read, so an item missing from the page can be told from one Rivian didn't return.
func logServiceCounts(ctx context.Context, info *ServiceInfo, role string, requests, visits serviceCounts) {
	part := func(state, ok string) string {
		if state != ServiceOK {
			return state
		}
		return ok
	}
	if role == "" {
		role = "unknown"
	}
	slog.InfoContext(ctx, "service tracker: read",
		"role", role,
		"requests", part(info.RequestsState, fmt.Sprintf("got=%d shown=%d closed=%d not_visible=%d", requests.got, requests.shown, requests.closed, requests.notVisible)),
		"visits", part(info.VisitsState, fmt.Sprintf("got=%d shown=%d cancelled=%d not_visible=%d other_vehicle=%d", visits.got, visits.shown, visits.cancelled, visits.notVisible, visits.otherVehicle)),
		"warranty", part(info.WarrantyState, strconv.Itoa(len(info.Warranty))),
		"maintenance", part(info.MaintenanceState, strconv.Itoa(len(info.Maintenance))))
}

// ServiceSource is what the service tracker needs from a Rivian account.
type ServiceSource interface {
	// ServiceInfo reads the vehicle's service data, or returns the held answer; fresh asks again unless the last read was moments ago. The
	// error is one that stops every read (paused, not signed in); a part that Rivian refuses is a state, not an error.
	ServiceInfo(ctx context.Context, vehicleID string, fresh bool) (*ServiceInfo, error)
}

var (
	_ ServiceSource = (*LiveClient)(nil)
	_ ServiceSource = (*ReplayClient)(nil)
	_ ServiceSource = unheldClient{}
)

// serviceRefusedClass is the result class of a service read Rivian refused (rivolt_rivian_results_total): expected for some accounts.
const serviceRefusedClass = "service_refused"

type serviceReadKey struct{}

// withServiceRead marks a call (a service read, or a trip sent to the truck) that must leave no mark on the account or on recording: its failure never raises needs_reauth, it is neither
// counted by the breaker nor sent while the breaker isn't closed, and it can't spend the last of the shared request budget.
func withServiceRead(ctx context.Context) context.Context {
	return context.WithValue(WithBackground(withDeferReauth(ctx)), serviceReadKey{}, true)
}

func isServiceRead(ctx context.Context) bool {
	v, _ := ctx.Value(serviceReadKey{}).(bool)
	return v
}

// callService sends one of serviceReads. Its error carries the operation, class and code only: the cause can hold a slice of the answer.
func callService[T any](ctx context.Context, c *LiveClient, op string, vars map[string]any) (T, error) {
	return callServiceDoc[T](ctx, c, op, "", vars)
}

// callServiceDoc is callService with another document for the same operation; "" is the one in serviceReads.
func callServiceDoc[T any](ctx context.Context, c *LiveClient, op, doc string, vars map[string]any) (T, error) {
	var zero T
	read, ok := serviceReads[op]
	if !ok {
		return zero, fmt.Errorf("rivian: %q is not a service read", op)
	}
	if doc != "" {
		read.doc = doc
	}
	headers, err := c.sessionHeaders()
	if err != nil {
		return zero, err
	}
	if read.on.appHeaders {
		headers = map[string]string{"u-sess": headers["u-sess"]}
	}
	ctx, cancel := context.WithTimeout(withServiceRead(ctx), *read.on.limit)
	defer cancel()
	out, err := doGraphQLAt[T](ctx, c, read.on.url(c), graphQLRequest{OperationName: op, Query: read.doc, Variables: vars, appHeaders: read.on.appHeaders}, headers)
	var ue *UpstreamError
	if errors.As(err, &ue) {
		err = &UpstreamError{Class: ue.Class, Op: ue.Op, HTTPStatus: ue.HTTPStatus, ExtCode: ue.ExtCode, Reason: ue.Reason, bodyCode: ue.bodyCode,
			timedOut: errors.Is(ctx.Err(), context.DeadlineExceeded)}
	}
	return out, err
}

// NoServiceAnswerError: not one part answered. Parts are the log lines ServiceInfo.Problems would have had.
type NoServiceAnswerError struct{ Parts []string }

func (e *NoServiceAnswerError) Error() string {
	return "rivian: no service answer: " + strings.Join(e.Parts, ", ")
}

// serviceSessionEnded: Rivian said the session is over, not that this account may not see the data.
func serviceSessionEnded(err error) bool {
	var ue *UpstreamError
	return errors.As(err, &ue) && ue.Class == ClassUserAction && !IsNotAvailable(err) && (ue.HTTPStatus == 401 || IsAuthFlavoredReason(ue.Reason))
}

// serviceState sorts a failed read. stop is true when no further read should be tried: we are paused or signed out, or Rivian asked us to slow down.
func serviceState(err error) (state string, stop bool) {
	var ue *UpstreamError
	if !errors.As(err, &ue) {
		return ServiceFailed, true // our own gates and session errors
	}
	if IsNotAvailable(err) {
		return ServiceRefused, false
	}
	return ServiceFailed, ue.Class == ClassRateLimited
}

func isUpstream(err error) bool {
	var ue *UpstreamError
	return errors.As(err, &ue)
}

// serviceProblem is a failed read for the log: its operation, error class, whether our time limit cut it, HTTP status, GraphQL error code
// and how long it took. Nothing else Rivian sent.
func serviceProblem(op string, err error, took time.Duration) string {
	ms := " " + strconv.FormatInt(took.Milliseconds(), 10) + "ms"
	var ue *UpstreamError
	if !errors.As(err, &ue) {
		return op + " not_sent" + ms
	}
	line := op + " " + ue.Class.String()
	if ue.timedOut {
		line += " timeout"
	}
	if ue.HTTPStatus != 0 {
		line += " http=" + strconv.Itoa(ue.HTTPStatus)
	}
	code := ue.ExtCode
	if code == "" {
		code = ue.bodyCode
	}
	switch {
	case code == "":
	case logCode.MatchString(code):
		line += " code=" + code
	default:
		line += " code=other" // not the shape of an error code, so it could be anything
	}
	return line + ms
}

// logCode is the shape of a GraphQL error code. No digits: an id or a VIN doesn't match.
var logCode = regexp.MustCompile(`^[A-Z_]{1,48}$`)

// errorBodyCode is the GraphQL error code in the body of an HTTP error, or "".
func errorBodyCode(raw []byte) string {
	var body struct {
		Errors []struct {
			Extensions struct {
				Code string `json:"code"`
			} `json:"extensions"`
		} `json:"errors"`
	}
	if json.Unmarshal(raw, &body) != nil || len(body.Errors) == 0 {
		return ""
	}
	return body.Errors[0].Extensions.Code
}

type serviceMemo struct {
	mu     sync.Mutex
	m      map[string]serviceHeld
	failed map[string]serviceFailedRead
}

type serviceHeld struct {
	info *ServiceInfo
	sess string
}

// serviceFailedRead is a read that reached Rivian and got nothing: it isn't repeated for serviceRefreshGap.
type serviceFailedRead struct {
	err  error
	sess string
	at   time.Time
}

// ServiceInfo implements ServiceSource. One read at a time per account: a second open waits for the first one's answer.
func (c *LiveClient) ServiceInfo(ctx context.Context, vehicleID string, fresh bool) (*ServiceInfo, error) {
	if strings.TrimSpace(vehicleID) == "" {
		return nil, errors.New("rivian: vehicleID is required")
	}
	c.service.mu.Lock()
	defer c.service.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err // gave up while waiting
	}
	c.mu.Lock()
	sess := c.userSessionToken
	c.mu.Unlock()
	ttl := serviceTTL
	if fresh {
		ttl = serviceRefreshGap
	}
	var held *ServiceInfo
	if h, ok := c.service.m[vehicleID]; ok && h.sess == sess && sess != "" {
		held = h.info
		if held.partial() {
			ttl = serviceRefreshGap // a part that failed may answer the next time
		}
		if time.Since(held.FetchedAt) < ttl {
			return held, nil
		}
	}
	if f, ok := c.service.failed[vehicleID]; ok && f.sess == sess && time.Since(f.at) < serviceRefreshGap {
		return nil, f.err
	}
	rctx, cancel := context.WithTimeout(ctx, serviceReadTimeout)
	defer cancel()
	info, err := c.readService(rctx, vehicleID)
	if ctx.Err() != nil {
		return nil, ctx.Err() // the user left: what came back by then says nothing, and the held answer stays
	}
	if err != nil {
		var none *NoServiceAnswerError
		if errors.As(err, &none) || errors.Is(err, ErrNeedsReauth) {
			if c.service.failed == nil || len(c.service.failed) >= maxServiceMemoEntries {
				c.service.failed = map[string]serviceFailedRead{}
			}
			c.service.failed[vehicleID] = serviceFailedRead{err: err, sess: sess, at: time.Now()}
		}
		return nil, err
	}
	delete(c.service.failed, vehicleID)
	info.keep(held)
	if c.service.m == nil || len(c.service.m) >= maxServiceMemoEntries {
		c.service.m = map[string]serviceHeld{}
	}
	c.service.m[vehicleID] = serviceHeld{info: info, sess: sess}
	return info, nil
}

// keep fills each part that failed this time from the last answer, and notes when that part was read.
func (i *ServiceInfo) keep(old *ServiceInfo) {
	if old == nil {
		return
	}
	part := func(name string, state *string, was string, copyPart func()) {
		if *state != ServiceFailed || was != ServiceOK {
			return
		}
		at, ok := old.Kept[name]
		if !ok {
			at = old.FetchedAt
		}
		if i.Kept == nil {
			i.Kept = map[string]time.Time{}
		}
		*state, i.Kept[name] = was, at
		copyPart()
	}
	part("requests", &i.RequestsState, old.RequestsState, func() { i.Requests = old.Requests })
	part("visits", &i.VisitsState, old.VisitsState, func() { i.Visits = old.Visits })
	part("warranty", &i.WarrantyState, old.WarrantyState, func() { i.Warranty = old.Warranty })
	part("maintenance", &i.MaintenanceState, old.MaintenanceState, func() { i.Maintenance = old.Maintenance })
}

// partial: something didn't answer this time.
func (i *ServiceInfo) partial() bool {
	if len(i.Kept) > 0 {
		return true
	}
	for _, v := range i.Visits {
		if v.EstimateState == ServiceFailed {
			return true
		}
	}
	for _, s := range []string{i.RequestsState, i.VisitsState, i.WarrantyState, i.MaintenanceState} {
		if s == ServiceFailed {
			return true
		}
	}
	return false
}

// readService asks the account first, then everything else at the same time, so a slow or hanging part costs only itself.
func (c *LiveClient) readService(ctx context.Context, vehicleID string) (*ServiceInfo, error) {
	info := &ServiceInfo{
		RequestsState: ServiceFailed, VisitsState: ServiceFailed, WarrantyState: ServiceFailed, MaintenanceState: ServiceFailed,
		Requests: []ServiceRequest{}, Visits: []ServiceVisit{}, Warranty: []ServiceWarranty{}, Maintenance: []ServiceMaintenance{},
	}
	var (
		mu       sync.Mutex // stopErr, answered and the slots
		stopErr  error
		answered bool
	)
	// A slot per log line, in a fixed order whatever order the answers come in.
	const (
		slotAccount = iota
		slotRequests
		slotVisits
		slotEstimates
		slotWarranty    = slotEstimates + maxServiceEstimates
		slotMaintenance = slotWarranty + 1
		slots           = slotMaintenance + 1
	)
	var problems [slots]string
	var requestCounts, visitCounts serviceCounts // each written by its own part
	// read runs one part and returns its state; a part that would start after a stop is left as failed without a call.
	read := func(slot int, op string, fn func() error) string {
		mu.Lock()
		stopped := stopErr != nil
		mu.Unlock()
		if stopped || ctx.Err() != nil {
			return ServiceFailed
		}
		start := time.Now()
		err := fn()
		took := time.Since(start)
		mu.Lock()
		defer mu.Unlock()
		if err == nil {
			answered = true
			return ServiceOK
		}
		if errors.Is(err, errServiceEmpty) {
			answered = true
			problems[slot] = op + " empty"
			return ServiceRefused
		}
		state, stop := serviceState(err)
		answered = answered || state == ServiceRefused
		// Of several, keep one of our own gates: it says why the others weren't sent.
		if stop && (stopErr == nil || !isUpstream(err)) {
			stopErr = err
		}
		problems[slot] = serviceProblem(op, err, took)
		return state
	}

	var acct serviceAccount
	var sessionOver bool
	account := read(slotAccount, opServiceAccount, func() (err error) {
		acct, err = c.serviceAccount(ctx, vehicleID)
		// Any signed-in account can read itself, so a refusal here means the session is over and the rest would only repeat it. It is still not
		// marked: the recording's own calls decide that. After this has answered, a refusal is about the one part.
		sessionOver = serviceSessionEnded(err)
		return err
	})
	if sessionOver {
		return nil, ErrNeedsReauth
	}

	var wg sync.WaitGroup
	// run starts one part. A panic in it would end the process, and recording with it: the part is left as failed. Its value isn't logged,
	// as it could hold a piece of the answer.
	run := func(slot int, op string, f func()) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				if recover() != nil {
					mu.Lock()
					defer mu.Unlock()
					problems[slot] = op + " panic"
				}
			}()
			f()
		}()
	}
	run(slotRequests, opServiceRequests, func() {
		info.RequestsState = read(slotRequests, opServiceRequests, func() (err error) {
			info.Requests, requestCounts, err = c.serviceRequests(ctx, vehicleID)
			return err
		})
	})
	info.AccountEmail, info.AccountRole = acct.email, acct.role
	if account != ServiceOK {
		info.VisitsState, info.WarrantyState = account, account
	} else {
		run(slotVisits, opServiceVisits, func() {
			info.VisitsState = read(slotVisits, opServiceVisits, func() (err error) {
				info.Visits, visitCounts, err = c.serviceVisits(ctx, acct, vehicleID)
				return err
			})
			asked := 0
			for i := range info.Visits {
				v := &info.Visits[i]
				if v.id == "" || v.Status == "done" || asked == maxServiceEstimates {
					continue
				}
				slot := slotEstimates + asked
				asked++
				run(slot, opServiceEstimate, func() {
					v.EstimateState = read(slot, opServiceEstimate, func() (err error) {
						v.EstimateTotal, v.Currency, err = c.serviceEstimate(ctx, v.id)
						return err
					})
				})
			}
		})
		run(slotWarranty, opServiceWarranty, func() {
			info.WarrantyState = read(slotWarranty, opServiceWarranty, func() (err error) {
				info.Warranty, err = c.serviceWarranty(ctx, acct.vin)
				return err
			})
		})
	}
	run(slotMaintenance, opServiceMaintenance, func() {
		info.MaintenanceState = read(slotMaintenance, opServiceMaintenance, func() (err error) {
			info.Maintenance, err = c.serviceMaintenance(ctx, vehicleID)
			return err
		})
	})
	wg.Wait()

	for _, p := range problems {
		if p != "" {
			info.Problems = append(info.Problems, p)
		}
	}
	if !answered {
		if stopErr != nil && !isUpstream(stopErr) {
			return nil, stopErr
		}
		return nil, &NoServiceAnswerError{Parts: info.Problems}
	}
	info.FetchedAt = time.Now().UTC()
	logServiceCounts(ctx, info, acct.role, requestCounts, visitCounts)
	return info, nil
}

// errServiceEmpty: a well-formed answer with nothing where the part should be, which is how a gateway can say "not for you".
var errServiceEmpty = errors.New("rivian: no service data in the answer")

// serviceAccountPlain is the account read without the fields only the page's words and the log need.
const serviceAccountPlain = `query getUserInfo { currentUser { id vehicles { id vin } } }`

// serviceRoles are the app's driver roles (3.18.0), highest first. Only these words are ever logged.
var serviceRoles = []string{"primary-owner", "owner", "driver", "passenger", "closures-only", "delivery", "valet", "driver-engineering",
	"viewer-engineering", "driver-limited", "provisioning-admin", "id-admin"}

// roleWord is the highest of the account's roles on the truck as a fixed word: "none" when Rivian gave none, "other" for one the app doesn't have.
func roleWord(roles []permissiveString) string {
	for _, known := range serviceRoles {
		for _, r := range roles {
			if string(r) == known {
				return known
			}
		}
	}
	for _, r := range roles {
		if r != "" {
			return "other"
		}
	}
	return "none"
}

type serviceAccount struct {
	id, vin string
	email   string          // of this account, for its own user's page; never logged
	role    string          // roleWord
	others  map[string]bool // ids and VINs of the account's other vehicles
}

func (c *LiveClient) serviceAccount(ctx context.Context, vehicleID string) (serviceAccount, error) {
	type answer = struct {
		CurrentUser *struct {
			ID       string           `json:"id"`
			Email    permissiveString `json:"email"`
			Vehicles []struct {
				ID    string             `json:"id"`
				VIN   string             `json:"vin"`
				Roles []permissiveString `json:"roles"`
			} `json:"vehicles"`
		} `json:"currentUser"`
	}
	asked := c.Snapshot().UserSessionToken
	data, err := callService[answer](ctx, c, opServiceAccount, nil)
	if refusedQuery(ctx, err) {
		data, err = callServiceDoc[answer](ctx, c, opServiceAccount, serviceAccountPlain, nil)
	}
	if err != nil {
		return serviceAccount{}, err
	}
	a := serviceAccount{others: map[string]bool{}}
	if data.CurrentUser == nil || data.CurrentUser.ID == "" {
		return a, errServiceEmpty
	}
	a.id, a.email = data.CurrentUser.ID, string(data.CurrentUser.Email)
	c.keepEmail(asked, a.email)
	var roles []permissiveString
	for _, v := range data.CurrentUser.Vehicles {
		if v.ID == vehicleID {
			a.vin = v.VIN
		}
	}
	// A second entry with this truck's VIN is this truck: its visits must not look like another truck's.
	for _, v := range data.CurrentUser.Vehicles {
		if v.ID != vehicleID && (a.vin == "" || v.VIN != a.vin) {
			a.others[v.ID], a.others[v.VIN] = true, true
		} else {
			roles = append(roles, v.Roles...)
		}
	}
	a.role = roleWord(roles)
	delete(a.others, "")
	return a, nil
}

// refusedQuery: Rivian answered the call with something other than a session end or a request to slow down, so a smaller query may still work.
func refusedQuery(ctx context.Context, err error) bool {
	var ue *UpstreamError
	return ctx.Err() == nil && errors.As(err, &ue) && !ue.timedOut && ue.Class != ClassRateLimited && ue.Class != ClassOutage && !serviceSessionEnded(err)
}

// keepEmail fills in the session's email from Rivian's own answer when it has none, and it is still the session that asked.
func (c *LiveClient) keepEmail(session, email string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.email == "" && session != "" && c.userSessionToken == session {
		c.email = email
	}
}

// What is listed follows the app (3.18.0): it lists a request that is awaiting review whatever else is said about it, and a work order it
// can't see it doesn't list. Where the app's two ways of judging differ, the item is shown.
func (c *LiveClient) serviceRequests(ctx context.Context, vehicleID string) ([]ServiceRequest, serviceCounts, error) {
	out, n := []ServiceRequest{}, serviceCounts{}
	data, err := callService[struct {
		Requests *struct {
			Result []struct {
				Title     *string `json:"title"`
				CreatedAt *string `json:"createdAt"`
				Status    *string `json:"status"`
				Is        *struct {
					AwaitingReview  *bool `json:"isAwaitingReview"`
					Scheduled       *bool `json:"isScheduled"`
					WorkStarted     *bool `json:"isWorkStarted"`
					Concluded       *bool `json:"isConcluded"`
					CustomerVisible *bool `json:"isCustomerVisible"`
				} `json:"interpretations"`
			} `json:"result"`
		} `json:"consumerServiceRequests"`
	}](ctx, c, opServiceRequests, map[string]any{"input": map[string]any{"filter": map[string]any{"assetId": []string{vehicleID}}}})
	if err != nil {
		return out, n, err
	}
	if data.Requests == nil {
		return out, n, errServiceEmpty
	}
	n.got = len(data.Requests.Result)
	for _, r := range data.Requests.Result {
		q := ServiceRequest{Title: serviceText(r.Title), CreatedAt: serviceTime(r.CreatedAt)}
		status := serviceWord(r.Status)
		open := strings.HasPrefix(status, "OPEN_")
		var reviewing, scheduled, started, concluded, hidden bool
		if r.Is != nil {
			reviewing, scheduled, started = yes(r.Is.AwaitingReview), yes(r.Is.Scheduled), yes(r.Is.WorkStarted)
			concluded, hidden = yes(r.Is.Concluded), no(r.Is.CustomerVisible)
		}
		reviewing = reviewing || status == "OPEN_IN_REVIEW" || status == "OPEN_STAGED" || status == "OPEN_READY"
		switch {
		case strings.HasPrefix(status, "CLOSED_") || (concluded && !open && !reviewing):
			n.closed++
			continue
		case hidden && !reviewing && !open && !scheduled && !started:
			n.notVisible++
			continue
		}
		switch {
		case started || status == "OPEN_IN_PROGRESS":
			q.Status = "in_progress"
		case scheduled || status == "OPEN_SCHEDULED":
			q.Status = "scheduled"
		case reviewing:
			q.Status = "awaiting_review"
		case status == "OPEN_ON_HOLD":
			q.Status = "on_hold"
		case status == "OPEN_DRAFT":
			q.Status = "draft"
		}
		if len(out) < maxServiceItems {
			out = append(out, q)
		}
	}
	n.shown = len(out)
	return out, n, nil
}

// appWorkOrderStatuses are the statuses the app lists a work order under when it judges by status.
var appWorkOrderStatuses = map[string]bool{"SCHEDULED": true, "PENDING_APPROVAL": true, "CONFIRMED": true, "IN_PROGRESS": true, "DELIVERED": true, "INVOICE_PAID": true}

func (c *LiveClient) serviceVisits(ctx context.Context, acct serviceAccount, vehicleID string) ([]ServiceVisit, serviceCounts, error) {
	out, n := []ServiceVisit{}, serviceCounts{}
	data, err := callService[struct {
		WorkOrders *[]struct {
			ID          string  `json:"id"`
			Type        *string `json:"workOrderType"`
			State       *string `json:"status"`
			SubState    *string `json:"subStatus"`
			CompletedAt *string `json:"completedAt"`
			Start       *string `json:"appointmentStartAtIso"`
			End         *string `json:"appointmentEndAtIso"`
			Vehicle     *struct {
				ID string `json:"id"`
			} `json:"vehicle"`
			Is *struct {
				AwaitingAuthorization *bool `json:"isAwaitingAuthorization"`
				BeingWorkedOn         *bool `json:"isBeingWorkedOn"`
				CustomerVisible       *bool `json:"isCustomerVisible"`
				EstimateApproved      *bool `json:"isEstimateApproved"`
				HandedOver            *bool `json:"isHandedOver"`
				ReadyForHandover      *bool `json:"isReadyForHandover"`
			} `json:"interpretations"`
			Appointment *struct {
				Start    *string `json:"visitStartAtIso"`
				End      *string `json:"visitEndAtIso"`
				Location *struct {
					Name        *string `json:"name"`
					DisplayName *string `json:"locationDisplayName"`
				} `json:"location"`
			} `json:"technicianAppointment"`
		} `json:"workOrders"`
	}](ctx, c, opServiceVisits, map[string]any{"rivianId": acct.id})
	if err != nil {
		return out, n, err
	}
	if data.WorkOrders == nil {
		return out, n, errServiceEmpty
	}
	n.got = len(*data.WorkOrders)
	for _, w := range *data.WorkOrders {
		// The answer is the whole account's. Which id Rivian puts here isn't known, so only another of its vehicles is left out.
		if w.Vehicle != nil && w.Vehicle.ID != vehicleID && acct.others[w.Vehicle.ID] {
			n.otherVehicle++
			continue
		}
		status, sub := serviceWord(w.State), serviceWord(w.SubState)
		var awaiting, approved, working, hidden, handedOver, ready bool
		if w.Is != nil {
			awaiting, approved, working = yes(w.Is.AwaitingAuthorization), yes(w.Is.EstimateApproved), yes(w.Is.BeingWorkedOn)
			hidden, handedOver, ready = no(w.Is.CustomerVisible), yes(w.Is.HandedOver), yes(w.Is.ReadyForHandover)
		}
		switch {
		case status == "CANCELLED" || sub == "CANCELLED":
			n.cancelled++
			continue
		case hidden && !appWorkOrderStatuses[status]:
			n.notVisible++
			continue
		}
		v := ServiceVisit{id: w.ID, StartsAt: serviceTime(w.Start), EndsAt: serviceTime(w.End), CompletedAt: serviceTime(w.CompletedAt)}
		if w.Type != nil {
			switch t := strings.ToUpper(*w.Type); {
			case strings.Contains(t, "MOBILE"):
				v.Kind = "mobile"
			case strings.Contains(t, "SERVICE_CENTER"):
				v.Kind = "service_center"
			}
		}
		if a := w.Appointment; a != nil {
			if v.StartsAt == nil {
				v.StartsAt, v.EndsAt = serviceTime(a.Start), serviceTime(a.End)
			}
			if a.Location != nil {
				if v.Location = serviceText(a.Location.DisplayName); v.Location == "" {
					v.Location = serviceText(a.Location.Name)
				}
			}
		}
		switch {
		case v.CompletedAt != nil || handedOver || status == "DELIVERED":
			v.Status = "done"
		case ready || status == "INVOICE_PAID" || sub == "INVOICE_PAID" || (status == "IN_PROGRESS" && sub == "WORK_COMPLETE"):
			v.Status = "ready"
		// As the app: its approval flag says so, or without any flags the status and sub-status together.
		case (awaiting && !approved) || (w.Is == nil && status == "PENDING_APPROVAL" && sub == "HOLD_FOR_APPROVAL"):
			v.Status = "awaiting_approval"
		case working || status == "IN_PROGRESS":
			v.Status = "in_progress"
		case status == "CONFIRMED":
			v.Status = "confirmed"
		case status == "SCHEDULED" || status == "PENDING_APPROVAL":
			v.Status = "scheduled"
		case status == "DRAFT":
			v.Status = "draft"
		}
		if len(out) < maxServiceItems {
			out = append(out, v)
		}
	}
	n.shown = len(out)
	return out, n, nil
}

func (c *LiveClient) serviceEstimate(ctx context.Context, workOrderID string) (*float64, string, error) {
	data, err := callService[struct {
		WorkOrder *struct {
			Order *struct {
				Currency *string    `json:"currency"`
				Total    looseValue `json:"total"`
			} `json:"orderDetails"`
		} `json:"queryByWorkOrderId"`
	}](ctx, c, opServiceEstimate, map[string]any{"workOrderId": workOrderID})
	if err != nil {
		return nil, "", err
	}
	if data.WorkOrder == nil {
		return nil, "", errServiceEmpty
	}
	o := data.WorkOrder.Order
	if o == nil {
		return nil, "", nil
	}
	cur := strings.ToUpper(serviceText(o.Currency))
	total, ok := o.Total.number()
	if !ok || len(cur) != 3 {
		return nil, "", nil // an amount with no currency can't be shown as money
	}
	return &total, cur, nil
}

func (c *LiveClient) serviceWarranty(ctx context.Context, vin string) ([]ServiceWarranty, error) {
	out := []ServiceWarranty{}
	if vin == "" {
		return out, errServiceEmpty
	}
	data, err := callService[struct {
		Warranty *struct {
			Policies *[]struct {
				Name     *string    `json:"warrantyTypeName"`
				Status   *string    `json:"warrantyPolicyStatus"`
				End      *string    `json:"coverageEndDate"`
				Distance looseValue `json:"coverageDistance"`
				Unit     *string    `json:"distanceUnitOfMeasure"`
			} `json:"warrantyPolicies"`
		} `json:"warrantyPolicyFromSAP"`
	}](ctx, c, opServiceWarranty, map[string]any{"vin": vin})
	if err != nil {
		return out, err
	}
	if data.Warranty == nil || data.Warranty.Policies == nil {
		return out, errServiceEmpty
	}
	for _, p := range *data.Warranty.Policies {
		w := ServiceWarranty{Name: serviceText(p.Name), EndsOn: serviceDay(p.End)}
		if w.Name == "" {
			continue
		}
		if p.Status != nil {
			switch strings.ToUpper(strings.TrimSpace(*p.Status)) {
			case "ACTIVE":
				t := true
				w.Active = &t
			case "INACTIVE", "EXPIRED", "VOID", "INVALID":
				f := false
				w.Active = &f
			}
		}
		if d, ok := p.Distance.number(); ok && d > 0 && p.Unit != nil {
			switch u := strings.ToUpper(strings.TrimSpace(*p.Unit)); {
			case strings.HasPrefix(u, "MI"):
				w.Miles = &d
			case strings.HasPrefix(u, "K"):
				mi := math.Round(d / 1.609344)
				w.Miles = &mi
			}
		}
		if out = append(out, w); len(out) == maxServiceItems {
			break
		}
	}
	return out, nil
}

func (c *LiveClient) serviceMaintenance(ctx context.Context, vehicleID string) ([]ServiceMaintenance, error) {
	out := []ServiceMaintenance{}
	data, err := callService[struct {
		CurrentUser *struct {
			Vehicles []struct {
				ID      string `json:"id"`
				Vehicle *struct {
					Schedule *struct {
						Sections []struct {
							Items []struct {
								Description *string `json:"description"`
								IsDue       *bool   `json:"isDue"`
							} `json:"items"`
						} `json:"sections"`
					} `json:"maintenanceSchedule"`
				} `json:"vehicle"`
			} `json:"vehicles"`
		} `json:"currentUser"`
	}](ctx, c, opServiceMaintenance, nil)
	if err != nil {
		return out, err
	}
	if data.CurrentUser == nil {
		return out, errServiceEmpty
	}
	for _, v := range data.CurrentUser.Vehicles {
		if v.ID != vehicleID || v.Vehicle == nil || v.Vehicle.Schedule == nil {
			continue
		}
		for _, s := range v.Vehicle.Schedule.Sections {
			for _, i := range s.Items {
				if d := serviceText(i.Description); d != "" && yes(i.IsDue) && len(out) < maxServiceItems {
					out = append(out, ServiceMaintenance{Description: d})
				}
			}
		}
		return out, nil
	}
	return out, errServiceEmpty
}

// serviceWord is one of Rivian's state words.
func serviceWord(s *string) string {
	if s == nil {
		return ""
	}
	return strings.ToUpper(strings.TrimSpace(*s))
}

func yes(b *bool) bool { return b != nil && *b }
func no(b *bool) bool  { return b != nil && !*b }

// serviceText is Rivian's text as one short line.
func serviceText(s *string) string {
	if s == nil {
		return ""
	}
	r := []rune(strings.Join(strings.Fields(*s), " "))
	if len(r) > maxServiceTextLen {
		r = append(r[:maxServiceTextLen-1], '…')
	}
	return string(r)
}

func serviceTime(s *string) *time.Time {
	if s == nil {
		return nil
	}
	t, err := parseInstant(*s)
	if err != nil {
		// The app reads appointment times without seconds.
		if t, err = time.Parse("2006-01-02T15:04Z07:00", strings.TrimSpace(*s)); err != nil {
			return nil
		}
		t = t.UTC()
	}
	return &t
}

// serviceDay is a date without a time: warranty dates have no zone, so they must not be shifted into one.
func serviceDay(s *string) string {
	if s == nil {
		return ""
	}
	v := strings.TrimSpace(*s)
	if len(v) >= 10 {
		if t, err := time.Parse("2006-01-02", v[:10]); err == nil {
			return t.Format("2006-01-02")
		}
	}
	for _, layout := range []string{"20060102", "01/02/2006"} {
		if t, err := time.Parse(layout, v); err == nil {
			return t.Format("2006-01-02")
		}
	}
	return ""
}

// looseValue is a number that may come as a JSON number or as text.
type looseValue struct{ raw string }

func (l *looseValue) UnmarshalJSON(b []byte) error {
	var s string
	if json.Unmarshal(b, &s) == nil {
		l.raw = s
		return nil
	}
	l.raw = string(b)
	return nil
}

func (l looseValue) number() (float64, bool) {
	f, err := strconv.ParseFloat(strings.ReplaceAll(strings.TrimSpace(l.raw), ",", ""), 64)
	return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
}

// ServiceInfo is the sample truck's made-up service data: a visit that is over, one to come with an estimate, an open request, two warranties and
// one thing due. It moves with the clock, so preview always has an appointment ahead. No Rivian call is made.
func (c *ReplayClient) ServiceInfo(_ context.Context, vehicleID string, _ bool) (*ServiceInfo, error) {
	if !c.Authenticated() {
		return nil, ErrNotAuthenticated
	}
	if c.noVehicle || vehicleID != c.vehicle.ID {
		return nil, ErrVehicleNotFound
	}
	return sampleServiceInfo(time.Now().UTC()), nil
}

func sampleServiceInfo(now time.Time) *ServiceInfo {
	day := now.Truncate(24 * time.Hour)
	at := func(days, hour int) *time.Time {
		t := day.AddDate(0, 0, days).Add(time.Duration(hour) * time.Hour)
		return &t
	}
	active, total, miles, pack := true, 184.5, 60000.0, 175000.0
	return &ServiceInfo{
		FetchedAt: now, RequestsState: ServiceOK, VisitsState: ServiceOK, WarrantyState: ServiceOK, MaintenanceState: ServiceOK,
		Requests: []ServiceRequest{{Title: "Charging stops early", CreatedAt: at(-3, 17), Status: "scheduled"}},
		Visits: []ServiceVisit{
			{Kind: "service_center", StartsAt: at(6, 17), EndsAt: at(6, 18), Location: "Example Service Center", Status: "awaiting_approval",
				EstimateState: ServiceOK, EstimateTotal: &total, Currency: "USD"},
			{Kind: "service_center", StartsAt: at(-45, 17), EndsAt: at(-45, 18), CompletedAt: at(-44, 22), Location: "Example Service Center", Status: "done"},
		},
		Warranty: []ServiceWarranty{
			{Name: "Comprehensive", Active: &active, EndsOn: day.AddDate(2, 3, 0).Format("2006-01-02"), Miles: &miles},
			{Name: "Battery pack", Active: &active, EndsOn: day.AddDate(5, 3, 0).Format("2006-01-02"), Miles: &pack},
		},
		Maintenance: []ServiceMaintenance{{Description: "Replace cabin air filter"}},
	}
}

func (unheldClient) ServiceInfo(context.Context, string, bool) (*ServiceInfo, error) {
	return nil, notHeld("ServiceInfo")
}
