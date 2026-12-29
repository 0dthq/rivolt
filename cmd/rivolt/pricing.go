package main

import (
	"context"
	"errors"
	"time"

	"github.com/apohor/rivolt/internal/chargers"
	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/dcfcrates"
	"github.com/apohor/rivolt/internal/rivian"
	"github.com/apohor/rivolt/internal/settings"
)

// dcfcMatchRadiusM is how far a recorded DC fast charge may sit from an
// NREL station and still be attributed to it: a large lot plus GPS
// error, well short of the next station over.
const dcfcMatchRadiusM = 250.0

// newDCFCPricer prices a DC fast charge Rivian didn't bill at the rate
// of the nearest NREL DCFC station's network, honouring the user's
// memberships (ss may be nil: guest rates). ok=false when no station is
// within dcfcMatchRadiusM or the archive isn't loaded: the session
// stays unpriced rather than getting a guessed rate stamped on it.
// Shared by the recorder and `rivolt reprice` so both price alike.
//
// onErr (may be nil) hears of a failed read behind a verdict, here and in
// the detector and estimator below. The recorder passes nil and prices with
// what it has; reprice stops, since a missed read looks like "no rate".
func newDCFCPricer(archive *chargers.Archive, ss *settings.Store, onErr func(error)) rivian.DCFCPriceLookup {
	return func(lat, lon float64) (float64, string, string, bool) {
		if archive == nil || (lat == 0 && lon == 0) {
			return 0, "", "", false
		}
		poi, ok, err := archive.Nearest(lat, lon, dcfcMatchRadiusM, chargers.FilterDCFC)
		reportStations(onErr, err)
		if err != nil || !ok {
			return 0, "", "", false
		}
		query := dcfcrates.StationQuery(poi.EVNetwork, poi.Name)
		var overrides []dcfcrates.NetworkOverride
		if ss != nil {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			nets, err := settings.GetChargingNetworks(ctx, ss)
			report(onErr, err)
			if err == nil {
				overrides = settings.AsOverrides(nets)
			}
			cancel()
		}
		rr := dcfcrates.ResolveRate(query, overrides)
		return rr.UserRate, "USD", rr.DisplayName, rr.UserRate > 0
	}
}

// newDCFCDetector detects and prices the network of a DC fast charge
// Rivian didn't bill (contract dcfc-auto-network v1): Rivian's
// isRivianCharger, then the user's own verified charge at the site
// (store, may be nil), then every archive DC station within the site
// radius, priced at the user's rate with their memberships (ss may be
// nil). enabled says whether the dcfc_auto_network flag covers this
// user; when it doesn't the detector reports off and the recorder keeps
// the plain pricer.
func newDCFCDetector(archive *chargers.Archive, ss *settings.Store, store *charges.Store, enabled func() bool, onErr func(error)) rivian.DCFCDetector {
	return func(lat, lon float64, rivianCharger bool, peakKW float64) (rivian.DCFCVerdict, bool) {
		if enabled == nil || !enabled() {
			return rivian.DCFCVerdict{}, false
		}
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		in := dcfcrates.DetectInput{RivianCharger: rivianCharger, PeakKW: peakKW}
		if lat != 0 || lon != 0 {
			if store != nil {
				rated := func(n string) bool { return dcfcrates.MatchNetwork(n).Slug != dcfcrates.UnmatchedNetwork.Slug }
				vn, ok, err := store.NearestVerifiedNetwork(ctx, lat, lon, dcfcrates.SiteMemoryRadiusM, rated)
				report(onErr, err)
				if err == nil && ok {
					in.Site = &dcfcrates.SiteMemory{Network: vn.Network, DistM: vn.DistM}
				}
			}
			if archive != nil {
				near, err := archive.Within(lat, lon, dcfcrates.SiteRadiusM, chargers.FilterDCFC)
				reportStations(onErr, err)
				if err == nil {
					for _, p := range near {
						in.Candidates = append(in.Candidates, dcfcrates.Candidate{
							Name: p.Name, Network: p.EVNetwork, DistM: p.DistM, MaxPowerKW: p.MaxPowerKW,
						})
					}
				}
			}
		}
		d := dcfcrates.Detect(in, "open")
		v := rivian.DCFCVerdict{Network: d.Network, State: d.State, Confidence: d.Confidence, Evidence: d.Evidence}
		if d.Query == "" {
			return v, true
		}
		var overrides []dcfcrates.NetworkOverride
		if ss != nil {
			nets, err := settings.GetChargingNetworks(ctx, ss)
			report(onErr, err)
			if err == nil {
				overrides = settings.AsOverrides(nets)
			}
		}
		rr := dcfcrates.ResolveRate(d.Query, overrides)
		v.Slug = rr.Slug
		if rr.UserRate > 0 {
			v.Priced, v.Rate, v.Currency, v.Network = true, rr.UserRate, "USD", rr.DisplayName
		}
		return v, true
	}
}

// newDCFCEstimator is the live recorder's fallback for a fast charge the
// user has no rate for: a typical public price the tracker has seen at the
// network (dcfcrates.ObservedRateAt), when the session started inside the
// report's 12 months and the user's currency is USD. The Tesla range takes
// the without-membership end unless the saved Tesla row says the user is a
// member. `rivolt reprice` uses it only with --estimate, on a listed set of
// charges. slug is the
// detected network's; "" finds it from the position like newDCFCPricer.
func newDCFCEstimator(archive *chargers.Archive, ss *settings.Store, onErr func(error)) rivian.DCFCEstimator {
	return func(slug string, lat, lon float64, start time.Time) (rivian.DCFCEstimate, bool) {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
		defer cancel()
		if ss != nil {
			cfg, err := settings.GetChargingConfig(ctx, ss)
			report(onErr, err)
			if err == nil && cfg.HomeCurrency != "" && cfg.HomeCurrency != "USD" {
				return rivian.DCFCEstimate{}, false
			}
		}
		var overrides []dcfcrates.NetworkOverride
		if ss != nil {
			nets, err := settings.GetChargingNetworks(ctx, ss)
			report(onErr, err)
			if err == nil {
				overrides = settings.AsOverrides(nets)
			}
		}
		name := ""
		if slug == "" {
			if archive == nil || (lat == 0 && lon == 0) {
				return rivian.DCFCEstimate{}, false
			}
			poi, ok, err := archive.Nearest(lat, lon, dcfcMatchRadiusM, chargers.FilterDCFC)
			reportStations(onErr, err)
			if err != nil || !ok {
				return rivian.DCFCEstimate{}, false
			}
			sn := dcfcrates.ResolveStop(dcfcrates.StationQuery(poi.EVNetwork, poi.Name), overrides)
			if sn.UserSet && sn.UserPerKWh > 0 {
				return rivian.DCFCEstimate{}, false // their own rate, which the pricer handles
			}
			slug, name = sn.Slug, sn.DisplayName
		}
		member := false
		for _, ov := range overrides {
			if ov.Slug == slug && ov.MemberActive {
				member = true
			}
		}
		rate, o, ok := dcfcrates.ObservedRateAt(slug, start, member)
		if !ok {
			return rivian.DCFCEstimate{}, false
		}
		if name == "" {
			if rr, ok := dcfcrates.ResolveRateBySlug(slug, nil); ok {
				name = rr.DisplayName
			}
		}
		return rivian.DCFCEstimate{Rate: rate, Currency: "USD", Network: name, Month: o.Month, URL: o.URL}, true
	}
}

func report(onErr func(error), err error) {
	if onErr != nil && err != nil {
		onErr(err)
	}
}

// errStations stands in for a charger archive error, which names the map
// tile it happened in: a charge's rough location, which callers may print.
var errStations = errors.New("the charger archive can't be read")

func reportStations(onErr func(error), err error) {
	if err != nil {
		report(onErr, errStations)
	}
}
