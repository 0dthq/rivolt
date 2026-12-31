// Package elevation looks up altitude (meters above sea level) for
// arbitrary lat/lon coordinates against the Mapzen Terrarium DEM
// (https://github.com/tilezen/joerd/blob/master/docs/formats.md#terrarium).
//
// Terrarium tiles are 256x256 PNGs hosted on AWS Open Data:
//
//	https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png
//
// Each pixel encodes elevation in meters with the formula:
//
//	height = (R * 256 + G + B / 256) - 32768
//
// We use zoom 12 (~9.5 m/pixel at the equator), which is well over
// the resolution we need for cabin-altitude charts and keeps tile
// counts small enough to LRU-cache in process memory.
//
// Hot-path semantics: Lookup is wired into the per-frame recorder
// path. Cache hits are O(microseconds). Cache misses kick off an
// asynchronous fetch and return ok=false; the next sample on the
// same tile (~9 km later, typically the very next frame) hits the
// warm cache. We never block the recorder on a network round trip.
//
// A tile source need not hold every zoom everywhere. With a
// FallbackZoom, a tile the source answers it does not have is
// remembered (not asked for again for a while) and the point is
// read at the fallback zoom instead.
package elevation

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	// DefaultZoom strikes the right balance between resolution
	// (~9.5 m/pixel at equator, sub-meter altitude error after
	// bilinear interp) and tile size (a single tile covers a 9-10 km
	// box, so a typical commute fits in 2-4 tiles).
	DefaultZoom = 12

	// DefaultTileURL is Mapzen's public Terrarium endpoint hosted on
	// AWS Open Data. Free, no key, no rate-limit (within reason).
	// NOTE: this leaks per-tile coordinates off-LAN; the recorder is
	// opt-in (ELEVATION_ENABLED=1) and operators are expected to
	// either point ELEVATION_TILES_URL at an in-cluster mirror or
	// run with a pre-warmed disk cache so tiles only fetch once.
	DefaultTileURL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"

	// DefaultCacheSize bounds in-memory tile retention. Each tile is
	// 256*256*2 = 128 KB of decoded int16 elevation grid, so 256
	// tiles ~= 32 MB heap. 256 tiles at z=12 covers ~2,400 km of
	// route history -- a personal-scale recorder rarely evicts.
	DefaultCacheSize = 256

	// fetchTimeout caps a single tile fetch (only ever runs in a
	// background goroutine; never blocks Lookup callers).
	fetchTimeout = 8 * time.Second

	// missingTTL is how long a tile the source did not have is not asked for again: long enough that a drive outside the source's
	// coverage asks once per tile, short enough that tiles added to the mirror are picked up without a restart.
	missingTTL = 6 * time.Hour
)

// errTileMissing is the source saying it has no such tile (as opposed to failing to answer).
var errTileMissing = errors.New("no such tile")

// Resolver answers (lat, lon) -> altitude lookups against a tile
// server, with a bounded LRU of decoded tile grids in front to keep
// the hot path lock-free on warm tiles. An optional disk cache
// (cacheDir) survives pod restarts and can be pre-warmed by the
// operator (rsync from a Terrarium dump) for fully-offline operation.
type Resolver struct {
	tileURL  string
	cacheDir string
	zoom     int
	fallback int // 0: none
	now      func() time.Time
	client   *http.Client
	logger   *slog.Logger
	maxTiles int

	mu       sync.Mutex
	cache    map[tileKey]*list.Element // -> *cacheEntry
	lru      *list.List
	inflight map[tileKey]struct{}
}

type tileKey struct {
	z, x, y int
}

type cacheEntry struct {
	key   tileKey
	grid  *tile     // nil: the source has no such tile
	until time.Time // for a missing tile, when to ask again
}

// tile holds a 256x256 elevation grid in meters. We pre-decode the
// PNG once on fetch so Lookup never touches image/png on the hot
// path.
type tile struct {
	w, h int
	// data[y*w+x] in meters (already RGB-decoded). int16 because
	// Earth's elevation range fits comfortably (-11000 to +9000)
	// and halves heap vs float32.
	data []int16
}

// Config bundles all Resolver knobs. Zero values fall back to
// package defaults; the empty CacheDir disables disk persistence.
type Config struct {
	// TileURL is the Terrarium tile template. Empty -> DefaultTileURL
	// (Mapzen on AWS Open Data, off-LAN).
	TileURL string
	// CacheDir, if non-empty, persists fetched PNGs to disk under
	// {dir}/{z}/{x}/{y}.png. Used both as a read-through cache (avoids
	// re-fetching after a pod restart) and as a self-hosted offline
	// store: an operator can rsync a pre-built Terrarium tile dump
	// here and leave TileURL empty/blackholed for fully-offline runs.
	CacheDir string
	// Zoom: 0 -> DefaultZoom (12).
	Zoom int
	// FallbackZoom is read where the source has no tile at Zoom. 0 -> no fallback; it must be below Zoom.
	FallbackZoom int
	// MaxTiles bounds the in-memory LRU. 0 -> DefaultCacheSize.
	MaxTiles int
	// HTTPClient: nil -> http.Client with 10s timeout.
	HTTPClient *http.Client
	// Logger: nil -> slog.Default().
	Logger *slog.Logger
}

// New constructs a Resolver from a Config. See Config field docs for
// per-field defaults.
func New(cfg Config) *Resolver {
	tileURL := cfg.TileURL
	if tileURL == "" {
		tileURL = DefaultTileURL
	}
	zoom := cfg.Zoom
	if zoom <= 0 || zoom > 15 {
		zoom = DefaultZoom
	}
	fallback := cfg.FallbackZoom
	if fallback < 0 || fallback >= zoom {
		fallback = 0
	}
	maxTiles := cfg.MaxTiles
	if maxTiles <= 0 {
		maxTiles = DefaultCacheSize
	}
	httpClient := cfg.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 10 * time.Second}
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	return &Resolver{
		tileURL:  tileURL,
		cacheDir: cfg.CacheDir,
		zoom:     zoom,
		fallback: fallback,
		now:      time.Now,
		client:   httpClient,
		logger:   logger,
		maxTiles: maxTiles,
		cache:    make(map[tileKey]*list.Element),
		lru:      list.New(),
		inflight: make(map[tileKey]struct{}),
	}
}

// Lookup returns the bilinearly-interpolated elevation at (lat, lon)
// in meters, or ok=false when the tile is not yet cached. On miss we
// asynchronously fetch the tile so subsequent lookups warm up; the
// caller (the recorder) must NOT block waiting -- elevation is
// best-effort and the column is nullable.
//
// Where the source has no tile at the resolver's zoom, the fallback
// zoom (if any) is read the same way.
//
// Returns ok=false (without scheduling a fetch) for invalid lat/lon
// (NaN, out-of-range) or for the (0, 0) "no fix" sentinel the
// recorder uses when GPS is unavailable.
func (r *Resolver) Lookup(lat, lon float64) (float64, bool) {
	if !validLatLon(lat, lon) {
		return 0, false
	}
	for _, z := range r.zooms() {
		xtile, ytile, fx, fy := tileCoords(lat, lon, z)
		key := tileKey{z: z, x: xtile, y: ytile}

		r.mu.Lock()
		if elem, ok := r.cache[key]; ok {
			entry := elem.Value.(*cacheEntry)
			if entry.grid != nil {
				r.lru.MoveToFront(elem)
				grid := entry.grid
				r.mu.Unlock()
				return grid.sample(fx, fy), true
			}
			if r.now().Before(entry.until) {
				r.lru.MoveToFront(elem)
				r.mu.Unlock()
				continue // known missing: the next zoom
			}
		}
		// Miss -- claim the slot, kick off a background fetch.
		if _, busy := r.inflight[key]; !busy {
			r.inflight[key] = struct{}{}
			go r.fetchTile(key)
		}
		r.mu.Unlock()
		return 0, false
	}
	return 0, false
}

func (r *Resolver) zooms() []int {
	if r.fallback == 0 {
		return []int{r.zoom}
	}
	return []int{r.zoom, r.fallback}
}

// fetching reports whether a tile covering the point is on its way.
func (r *Resolver) fetching(lat, lon float64) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, z := range r.zooms() {
		xtile, ytile, _, _ := tileCoords(lat, lon, z)
		if _, busy := r.inflight[tileKey{z: z, x: xtile, y: ytile}]; busy {
			return true
		}
	}
	return false
}

// LookupBlocking is Lookup that waits (up to ctx) for a missing tile instead of returning ok=false: a caller that needs the number now (the
// trip planner's climb along a route) rather than best effort. It shares the in-flight guard with Lookup, so a tile is fetched once.
func (r *Resolver) LookupBlocking(ctx context.Context, lat, lon float64) (float64, bool) {
	if !validLatLon(lat, lon) {
		return 0, false
	}
	// One round per zoom: a missing tile answers only once its fetch is over, and then the fallback's fetch starts.
	for range r.zooms() {
		if v, ok := r.Lookup(lat, lon); ok {
			return v, true // a warm tile; a miss has just started the fetch
		}
		for r.fetching(lat, lon) {
			select {
			case <-ctx.Done():
				return 0, false
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	// The fetches are over: the tile is cached now, or it will not arrive (404 over open ocean, a failed GET) and this answers ok=false.
	return r.Lookup(lat, lon)
}

// fetchTile resolves a tile via (1) disk cache, then (2) HTTP, and
// stores the decoded result in the in-memory cache. Errors are logged
// and dropped, and the next Lookup asks again, except where the source
// says it has no such tile (404, or a placeholder image): that is
// remembered for missingTTL. The inflight guard prevents duplicate
// concurrent fetches.
func (r *Resolver) fetchTile(key tileKey) {
	defer func() {
		r.mu.Lock()
		delete(r.inflight, key)
		r.mu.Unlock()
	}()

	if t, ok := r.readDisk(key); ok {
		r.store(key, t)
		return
	}

	body, err := r.fetchHTTP(key)
	if errors.Is(err, errTileMissing) {
		r.store(key, nil)
		return
	}
	if err != nil {
		r.logger.Debug("elevation: fetch failed", "key", key, "err", err.Error())
		return
	}
	t, err := decodePNGBytes(body)
	if err != nil {
		r.logger.Debug("elevation: png decode failed", "key", key, "err", err.Error())
		return
	}
	if t == nil {
		// 1x1 placeholder over open ocean etc. -- not worth caching
		// to disk.
		r.store(key, nil)
		return
	}
	r.writeDisk(key, body)
	r.store(key, t)
}

// fetchHTTP performs the upstream tile GET and returns the raw PNG
// bytes (so we can persist the exact server response to disk before
// decoding).
func (r *Resolver) fetchHTTP(key tileKey) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), fetchTimeout)
	defer cancel()

	url := buildTileURL(r.tileURL, key.z, key.x, key.y)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("build request: %w", err)
	}
	req.Header.Set("Accept", "image/png")
	req.Header.Set("User-Agent", "rivolt/elevation")

	resp, err := r.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer func() { _, _ = io.Copy(io.Discard, resp.Body); _ = resp.Body.Close() }()
	if resp.StatusCode == http.StatusNotFound {
		return nil, errTileMissing
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("non-200: %d", resp.StatusCode)
	}
	// Cap at 1 MB; a 256x256 Terrarium PNG is ~150 KB.
	const maxBytes = 1 << 20
	return io.ReadAll(io.LimitReader(resp.Body, maxBytes))
}

// readDisk loads a previously-cached tile. Returns ok=false on any
// error (cache disabled, file missing, decode failure) -- callers
// fall back to HTTP. We never propagate disk errors: a corrupt file
// just gets re-fetched.
func (r *Resolver) readDisk(key tileKey) (*tile, bool) {
	if r.cacheDir == "" {
		return nil, false
	}
	path := r.diskPath(key)
	data, err := os.ReadFile(path)
	if err != nil {
		if !errors.Is(err, os.ErrNotExist) {
			r.logger.Debug("elevation: disk read failed", "path", path, "err", err.Error())
		}
		return nil, false
	}
	t, err := decodePNGBytes(data)
	if err != nil || t == nil {
		// Stale / corrupt file -- delete so the HTTP fallback can
		// repopulate cleanly.
		_ = os.Remove(path)
		return nil, false
	}
	return t, true
}

// writeDisk persists raw PNG bytes to {cacheDir}/{z}/{x}/{y}.png via
// a temp-file-and-rename so a crash can't leave a half-written file
// that readDisk would later treat as poisonous.
func (r *Resolver) writeDisk(key tileKey, data []byte) {
	if r.cacheDir == "" || len(data) == 0 {
		return
	}
	path := r.diskPath(key)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		r.logger.Debug("elevation: mkdir failed", "path", path, "err", err.Error())
		return
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".tile-*.png")
	if err != nil {
		r.logger.Debug("elevation: tempfile failed", "path", path, "err", err.Error())
		return
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		_ = os.Remove(tmpName)
		r.logger.Debug("elevation: temp write failed", "path", path, "err", err.Error())
		return
	}
	if err := tmp.Close(); err != nil {
		_ = os.Remove(tmpName)
		r.logger.Debug("elevation: temp close failed", "path", path, "err", err.Error())
		return
	}
	if err := os.Rename(tmpName, path); err != nil {
		_ = os.Remove(tmpName)
		r.logger.Debug("elevation: rename failed", "path", path, "err", err.Error())
	}
}

func (r *Resolver) diskPath(key tileKey) string {
	return filepath.Join(
		r.cacheDir,
		fmt.Sprintf("%d", key.z),
		fmt.Sprintf("%d", key.x),
		fmt.Sprintf("%d.png", key.y),
	)
}

// store inserts/updates the cache entry (t nil: the source has no such tile) and enforces the LRU bound.
func (r *Resolver) store(key tileKey, t *tile) {
	r.mu.Lock()
	defer r.mu.Unlock()
	until := time.Time{}
	if t == nil {
		until = r.now().Add(missingTTL)
	}
	if elem, ok := r.cache[key]; ok {
		entry := elem.Value.(*cacheEntry)
		entry.grid, entry.until = t, until
		r.lru.MoveToFront(elem)
		return
	}
	entry := &cacheEntry{key: key, grid: t, until: until}
	elem := r.lru.PushFront(entry)
	r.cache[key] = elem
	for r.lru.Len() > r.maxTiles {
		oldest := r.lru.Back()
		if oldest == nil {
			break
		}
		r.lru.Remove(oldest)
		delete(r.cache, oldest.Value.(*cacheEntry).key)
	}
}

func buildTileURL(tmpl string, z, x, y int) string {
	url := tmpl
	url = replaceAll(url, "{z}", fmt.Sprint(z))
	url = replaceAll(url, "{x}", fmt.Sprint(x))
	url = replaceAll(url, "{y}", fmt.Sprint(y))
	return url
}

// replaceAll is strings.ReplaceAll inlined to avoid the strings
// import dependency on this hot-ish helper. Keeps the package
// dep-free beyond the standard library.
func replaceAll(s, old, new string) string {
	out := make([]byte, 0, len(s))
	i := 0
	for i < len(s) {
		if i+len(old) <= len(s) && s[i:i+len(old)] == old {
			out = append(out, new...)
			i += len(old)
			continue
		}
		out = append(out, s[i])
		i++
	}
	return string(out)
}
