package rivian

import (
	"encoding/json"
	"errors"
	"log/slog"
	"sync/atomic"
	"time"
)

// WSFrameDropObserver, when set (once, at startup, before serving), is told
// each time a received "next" frame is dropped because its subscription's
// channel was full; main counts them. Never given an id.
var WSFrameDropObserver func()

// wsDropLogEvery bounds the Warn line: a stalled consumer drops every frame.
const wsDropLogEvery = time.Minute

var wsDropLastLog atomic.Int64 // unix nanos of the last Warn

// wsSubBuffer is how many frames one subscription may queue while its consumer
// is busy (a frame handler writes to the database). The gateway answers a
// subscribe with the last frame of every topic at once, 20 or more on the
// drive-dynamics subscription, so 16 slots lost the end of that burst whenever
// the first frame took a few milliseconds. An empty slot costs 24 bytes.
const wsSubBuffer = 256

// errWSSubBehind ends a subscription whose queue was full: a frame was lost,
// and every feed sends changes only, so the state built from it may be wrong
// until each field next changes. Subscribing again makes the gateway re-send
// the current state; the monitor still ignores a re-sent driving gear, drive
// mode or power state older than parallaxGearMaxAge, as after any reconnect.
var errWSSubBehind = errors.New("ws subscription fell behind, frames lost")

// deliverFrame hands one payload to a subscription without blocking the single
// reader goroutine (called only from it). When the queue is full the frame is
// dropped, counted and logged at Warn (once a minute), and the subscription
// ends with errWSSubBehind: its consumer handles what is queued and subscribes
// again. Nothing after the gap is delivered.
func (m *wsMux) deliverFrame(sub *wsSub, payload json.RawMessage) bool {
	if !sub.behind {
		select {
		case sub.framesCh <- payload:
			return true
		default:
		}
		// The sub stays in the dispatch table, so its unsubscribe still sends "complete".
		sub.behind = true
		select {
		case sub.errCh <- errWSSubBehind:
		default:
		}
	}
	if f := WSFrameDropObserver; f != nil {
		f()
	}
	now := time.Now().UnixNano()
	if last := wsDropLastLog.Load(); now-last >= int64(wsDropLogEvery) && wsDropLastLog.CompareAndSwap(last, now) {
		slog.Warn("ws frame dropped: subscription consumer is behind", "sub_buffer", cap(sub.framesCh))
	}
	return false
}
