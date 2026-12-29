package chargers

import (
	"bytes"
	"compress/gzip"
	"context"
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

	mu   sync.Mutex
	cur  *rangedFile
	read time.Time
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
	// Never queue behind a fetch that hangs: use what there is, or give up.
	if !r.mu.TryLock() {
		return nil, errBusy
	}
	defer r.mu.Unlock()
	if r.cur != nil && r.cur != stale && time.Since(r.read) < rangedTTL {
		return r.cur, nil
	}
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
	end := h.RootOffset + h.RootLength
	if end > uint64(len(head)) {
		return nil, errors.New("chargers: root directory outside the head of the file")
	}
	f := &rangedFile{etag: etag, header: h, root: pm.DeserializeEntries(bytes.NewBuffer(head[h.RootOffset:end]), h.InternalCompression)}
	r.cur, r.read = f, time.Now()
	return f, nil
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
			leaf, _ = f.leaves.LoadOrStore(offset, pm.DeserializeEntries(bytes.NewBuffer(b), f.header.InternalCompression))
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
	if f.header.TileCompression == pm.Gzip {
		gz, err := gzip.NewReader(bytes.NewReader(raw))
		if err != nil {
			return nil, err
		}
		defer func() { _ = gz.Close() }()
		if raw, err = io.ReadAll(io.LimitReader(gz, rangedMaxGet)); err != nil {
			return nil, err
		}
	}
	return decodePOIs(raw, chargersZoom, x, y)
}

// Within returns every feature within maxM of the point, nearest first; maxM must be smaller than a tile (about 2 km).
func (r *Ranged) Within(ctx context.Context, lat, lon, maxM float64) ([]NearPOI, error) {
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
	for x := lonToTileX(lon-dLon, chargersZoom); x <= lonToTileX(lon+dLon, chargersZoom); x++ {
		for y := latToTileY(lat+dLat, chargersZoom); y <= latToTileY(lat-dLat, chargersZoom); y++ {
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
