package chargers

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"sync"
	"time"

	pm "github.com/protomaps/go-pmtiles/pmtiles"
)

// Ranged reads a PMTiles file in pieces: the header and root directory once, then only the directory and tiles around the point asked
// about. For a file too large to hold in every pod's memory (hosts.pmtiles). Concurrent-safe.
type Ranged struct {
	url    string
	client *http.Client

	fetch sync.Mutex // held while the header is being read, never waited for
	mu    sync.Mutex // guards the fields below, never held over a request
	cur   *rangedFile
	read  time.Time
	err   error // of the last read with nothing to fall back on
	errAt time.Time
}

// rangedFile is what is kept of one build of the file.
type rangedFile struct {
	etag   string
	header pm.HeaderV3
	root   []pm.EntryV3
	leaves sync.Map // offset -> []pm.EntryV3; bounded by the file's own directory count
}

const (
	rangedHead   = 16384 // the format keeps the header and root directory inside this
	rangedMaxGet = 4 << 20
	rangedTTL    = 6 * time.Hour
	rangedRetry  = time.Minute // after a failed read, leave the server alone this long
	rangedMaxLat = 85.05       // the map's own limit
)

var (
	errChanged = errors.New("chargers: file changed while reading")
	errBusy    = errors.New("chargers: still opening the file")
)

// NewRanged reads url on first use; the server must answer range requests.
func NewRanged(url string) *Ranged {
	return &Ranged{url: url, client: &http.Client{Timeout: 5 * time.Second}}
}

// get reads length bytes at offset; a non-empty etag must still be the file's.
func (r *Ranged) get(ctx context.Context, offset, length uint64, etag string) ([]byte, string, error) {
	if length == 0 || length > rangedMaxGet {
		return nil, "", fmt.Errorf("chargers: bad range of %d bytes", length)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.url, nil)
	if err != nil {
		return nil, "", err
	}
	req.Header.Set("Range", fmt.Sprintf("bytes=%d-%d", offset, offset+length-1))
	res, err := r.client.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer func() { _ = res.Body.Close() }()
	// A server without range support would send the whole file: refuse it.
	if res.StatusCode != http.StatusPartialContent {
		return nil, "", fmt.Errorf("chargers: range request answered %d", res.StatusCode)
	}
	got := res.Header.Get("ETag")
	if etag != "" && got != etag {
		return nil, "", errChanged
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, int64(length)))
	return b, got, err
}

// open returns the current file's header and root, reading them again every few hours or when told the file changed.
func (r *Ranged) open(ctx context.Context, stale *rangedFile) (*rangedFile, error) {
	r.mu.Lock()
	cur, read, lastErr, errAt := r.cur, r.read, r.err, r.errAt
	r.mu.Unlock()
	if cur == stale {
		cur = nil
	}
	if cur != nil && time.Since(read) < rangedTTL {
		return cur, nil
	}
	if cur == nil && stale == nil && lastErr != nil && time.Since(errAt) < rangedRetry {
		return nil, lastErr
	}
	// Never queue behind a fetch that hangs: use what there is, or give up.
	if !r.fetch.TryLock() {
		if cur != nil {
			return cur, nil
		}
		return nil, errBusy
	}
	defer r.fetch.Unlock()
	f, err := r.load(ctx)
	r.mu.Lock()
	defer r.mu.Unlock()
	switch {
	case err == nil:
		r.cur, r.read, r.err = f, time.Now(), nil
	case cur != nil: // keep serving the one in hand, and try again shortly
		r.read = time.Now().Add(rangedRetry - rangedTTL)
		return cur, nil
	case !errors.Is(err, context.Canceled): // a caller who left says nothing about the server
		r.err, r.errAt = err, time.Now()
	}
	return f, err
}

func (r *Ranged) load(ctx context.Context) (*rangedFile, error) {
	head, etag, err := r.get(ctx, 0, rangedHead, "")
	if err != nil {
		return nil, err
	}
	if len(head) < pm.HeaderV3LenBytes {
		return nil, errors.New("chargers: short header")
	}
	h, err := pm.DeserializeHeader(head[:pm.HeaderV3LenBytes])
	if err != nil {
		return nil, err
	}
	// Each on its own: the sum of two made-up numbers can wrap round.
	if h.RootOffset > uint64(len(head)) || h.RootLength > uint64(len(head))-h.RootOffset {
		return nil, errors.New("chargers: root directory outside the head of the file")
	}
	root, err := directory(head[h.RootOffset:h.RootOffset+h.RootLength], h.InternalCompression)
	if err != nil {
		return nil, err
	}
	return &rangedFile{etag: etag, header: h, root: root}, nil
}

// unpack reads gzip or plain bytes, to a limit.
func unpack(raw []byte, c pm.Compression) ([]byte, error) {
	switch c {
	case pm.NoCompression:
		return raw, nil
	case pm.Gzip:
		gz, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		defer func() { _ = gz.Close() }()
		return io.ReadAll(io.LimitReader(gz, rangedMaxGet))
	}
	return nil, fmt.Errorf("chargers: unknown compression %d", c)
}

// directory parses a PMTiles directory. The library panics on a compression it doesn't know and reserves room for whatever count the
// file states, so both are checked first.
func directory(raw []byte, c pm.Compression) ([]pm.EntryV3, error) {
	b, err := unpack(raw, c)
	if err != nil {
		return nil, err
	}
	n, size := binary.Uvarint(b)
	if size <= 0 || n > uint64(len(b))/4 { // every entry takes at least four bytes
		return nil, errors.New("chargers: damaged directory")
	}
	return pm.DeserializeEntries(bytes.NewBuffer(b), pm.NoCompression), nil
}

func (r *Ranged) tile(ctx context.Context, f *rangedFile, x, y uint32) ([]POI, error) {
	id := pm.ZxyToID(chargersZoom, x, y)
	entry, ok := pm.FindTile(f.root, id)
	if !ok {
		return nil, nil
	}
	if entry.RunLength == 0 {
		offset := f.header.LeafDirectoryOffset + entry.Offset
		leaf, ok := f.leaves.Load(offset)
		if !ok {
			b, _, err := r.get(ctx, offset, uint64(entry.Length), f.etag)
			if err != nil {
				return nil, err
			}
			entries, err := directory(b, f.header.InternalCompression)
			if err != nil {
				return nil, err
			}
			leaf, _ = f.leaves.LoadOrStore(offset, entries)
		}
		entry, ok = pm.FindTile(leaf.([]pm.EntryV3), id)
		if !ok || entry.RunLength == 0 {
			return nil, nil
		}
	}
	raw, _, err := r.get(ctx, f.header.TileDataOffset+entry.Offset, uint64(entry.Length), f.etag)
	if err != nil {
		return nil, err
	}
	if raw, err = unpack(raw, f.header.TileCompression); err != nil {
		return nil, err
	}
	return decodePOIs(raw, chargersZoom, x, y)
}

// Within returns every feature within maxM of the point, nearest first; maxM must be smaller than a tile (about 2 km).
func (r *Ranged) Within(ctx context.Context, lat, lon, maxM float64) ([]NearPOI, error) {
	// Off the map there are no tiles, and the tile numbers computed there run wild.
	if !(math.Abs(lat) <= rangedMaxLat && math.Abs(lon) <= 180) {
		return nil, nil
	}
	var stale *rangedFile
	for {
		f, err := r.open(ctx, stale)
		if err != nil {
			return nil, err
		}
		out, err := r.within(ctx, f, lat, lon, maxM)
		if errors.Is(err, errChanged) && stale == nil {
			stale = f
			continue
		}
		return out, err
	}
}

func (r *Ranged) within(ctx context.Context, f *rangedFile, lat, lon, maxM float64) ([]NearPOI, error) {
	dLat := maxM / 111_320
	dLon := dLat / math.Max(math.Cos(lat*math.Pi/180), 0.01)
	var out []NearPOI
	// Only the tiles the circle touches: usually one.
	last := uint32(1)<<chargersZoom - 1
	west, east := lonToTileX(math.Max(lon-dLon, -180), chargersZoom), min(lonToTileX(math.Min(lon+dLon, 180), chargersZoom), last)
	north, south := latToTileY(math.Min(lat+dLat, rangedMaxLat), chargersZoom), min(latToTileY(math.Max(lat-dLat, -rangedMaxLat), chargersZoom), last)
	for x := west; x <= east; x++ {
		for y := north; y <= south; y++ {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			pois, err := r.tile(ctx, f, x, y)
			if err != nil {
				return nil, err
			}
			for _, p := range pois {
				if d := haversineM(lat, lon, p.Lat, p.Lon); d <= maxM {
					out = append(out, NearPOI{POI: p, DistM: d})
				}
			}
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].DistM < out[j].DistM })
	return out, nil
}
