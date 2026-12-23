package rivian

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// feedServer acknowledges each connection and hands every subscribe frame to serve, with the 1-based number of the connection.
func feedServer(t *testing.T, serve func(ctx context.Context, c *websocket.Conn, id string, conn int)) *LiveClient {
	t.Helper()
	var conns atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"graphql-transport-ws"}})
		if err != nil {
			return
		}
		n := int(conns.Add(1))
		ctx := r.Context()
		for {
			_, data, err := c.Read(ctx)
			if err != nil {
				return
			}
			var f struct{ ID, Type string }
			if json.Unmarshal(data, &f) != nil {
				continue
			}
			switch f.Type {
			case "connection_init":
				_ = c.Write(ctx, websocket.MessageText, []byte(`{"type":"connection_ack"}`))
			case "subscribe":
				serve(ctx, c, f.ID, n)
			}
		}
	}))
	t.Cleanup(srv.Close)
	c := NewLive()
	c.userSessionToken = "u"
	c.wsEndpointOverride = "ws" + strings.TrimPrefix(srv.URL, "http")
	return c
}

func sendNumbered(ctx context.Context, c *websocket.Conn, id string, from, to int) {
	for i := from; i < to; i++ {
		_ = c.Write(ctx, websocket.MessageText, []byte(fmt.Sprintf(`{"id":%q,"type":"next","payload":%d}`, id, i)))
	}
}

// allTopics is every topic the drive-dynamics subscription can carry: the gateway answers a subscribe with one frame for each.
func allTopics() int {
	const base = 12 // the fixed list in SubscribeDriveDynamics
	return base + len(CaptureRVMs) + len(pxNextRVMs) + len(NavCountRVMs)
}

// The gateway answers a subscribe with the last frame of every topic, all at once. The consumer is still busy with the first one (it writes to
// the database), and must get every one of them.
func TestSnapshotBurstSurvivesABusyConsumer(t *testing.T) {
	n := allTopics()
	sent := make(chan struct{})
	c := feedServer(t, func(ctx context.Context, conn *websocket.Conn, id string, _ int) {
		sendNumbered(ctx, conn, id, 0, n)
		// A ping the client answers only after it has read every frame before it.
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`))
		_, _, _ = conn.Read(ctx)
		close(sent)
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	done := errors.New("done")
	var got []string
	err := c.runGenericSubscription(ctx, "u", subParams{operationName: "T", vehicleID: "v"}, func(raw json.RawMessage) error {
		if len(got) == 0 {
			select {
			case <-sent:
			case <-ctx.Done():
			}
		}
		got = append(got, string(raw))
		if len(got) == n {
			return done
		}
		return nil
	})
	if !errors.Is(err, done) {
		t.Fatalf("consumer got %d of %d snapshot frames (err %v)", len(got), n, err)
	}
	for i, g := range got {
		if g != fmt.Sprint(i) {
			t.Fatalf("frame %d is %s: out of order", i, g)
		}
	}
}

// A consumer stuck for longer than the queue lasts loses frames, so the subscription must not carry on as if nothing were missing: what was
// queued is handled in order, nothing after the gap is, and the loop subscribes again, which re-sends the current state.
func TestFullQueueEndsTheSubscriptionAndResubscribes(t *testing.T) {
	const state = 1_000_000
	sent := make(chan struct{})
	c := feedServer(t, func(ctx context.Context, conn *websocket.Conn, id string, n int) {
		if n > 1 {
			sendNumbered(ctx, conn, id, state, state+1)
			return
		}
		sendNumbered(ctx, conn, id, 0, 3*wsSubBuffer)
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`))
		_, _, _ = conn.Read(ctx)
		close(sent)
		sendNumbered(ctx, conn, id, 3*wsSubBuffer, 3*wsSubBuffer+5) // after the gap
	})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	var got []int
	var ends []error
	_ = subscribeLoop(ctx, func(ctx context.Context) error {
		err := c.runGenericSubscription(ctx, "u", subParams{operationName: "T", vehicleID: "v"}, func(raw json.RawMessage) error {
			if len(got) == 0 {
				select {
				case <-sent:
				case <-ctx.Done():
				}
			}
			var i int
			_ = json.Unmarshal(raw, &i)
			got = append(got, i)
			if i == state {
				cancel()
			}
			return nil
		})
		ends = append(ends, err)
		return err
	}, nil, func(time.Duration) <-chan time.Time { return time.After(0) })

	if len(ends) == 0 || !errors.Is(ends[0], errWSSubBehind) {
		t.Fatalf("subscription ended with %v, want errWSSubBehind", ends)
	}
	if len(got) < 2 || got[len(got)-1] != state {
		t.Fatalf("handled %d frames, last %v: the current state never arrived", len(got), got[max(0, len(got)-1):])
	}
	queued := got[:len(got)-1]
	if len(queued) < wsSubBuffer {
		t.Errorf("handled %d queued frames, want at least the %d that fitted", len(queued), wsSubBuffer)
	}
	for i, g := range queued {
		if g != i {
			t.Fatalf("frame %d handled as number %d: a frame after the gap got through", g, i)
		}
	}
}

// Frames already queued when the connection closes (Rivian does so about every 3 minutes) are handled, not thrown away.
func TestQueuedFramesSurviveAClose(t *testing.T) {
	const n = 40
	c := feedServer(t, func(ctx context.Context, conn *websocket.Conn, id string, _ int) {
		sendNumbered(ctx, conn, id, 0, n)
		_ = conn.Close(4420, "Connection TTL expired")
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	got := 0
	err := c.runGenericSubscription(ctx, "u", subParams{operationName: "T", vehicleID: "v"}, func(json.RawMessage) error {
		if got == 0 {
			c.muxMu.Lock()
			m := c.mux
			c.muxMu.Unlock()
			select {
			case <-m.doneCh: // the reader has seen the close
			case <-ctx.Done():
			}
		}
		got++
		return nil
	})
	if !isTTLClose(err) {
		t.Fatalf("ended with %v, want the TTL close", err)
	}
	if got != n {
		t.Errorf("handled %d of %d frames received before the close", got, n)
	}
}

// Once the site has lost the lease another one records: queued frames are left alone.
func TestQueuedFramesAreNotHandledAfterLeaseLoss(t *testing.T) {
	sent := make(chan struct{})
	c := feedServer(t, func(ctx context.Context, conn *websocket.Conn, id string, _ int) {
		sendNumbered(ctx, conn, id, 0, 40)
		_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`))
		_, _, _ = conn.Read(ctx)
		close(sent)
	})
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	got := 0
	err := c.runGenericSubscription(ctx, "u", subParams{operationName: "T", vehicleID: "v"}, func(json.RawMessage) error {
		if got == 0 {
			<-sent
			c.muxMu.Lock()
			m := c.mux
			c.muxMu.Unlock()
			m.close(ErrLeaseLost)
		}
		got++
		return nil
	})
	if !errors.Is(err, ErrLeaseLost) {
		t.Fatalf("ended with %v, want ErrLeaseLost", err)
	}
	if got != 1 {
		t.Errorf("handled %d frames, want only the one in hand when the lease was lost", got)
	}
}

// The lease can go after the session has already ended for another reason, while its queue is being handled: a full queue (errCh is then taken,
// so ErrLeaseLost never gets in) or a closed connection (nothing watches the lease any more). Handling stops there too.
func TestQueuedFramesStopWhenTheLeaseGoesDuringTheDrain(t *testing.T) {
	const before = 3 // frames handled before the lease is lost
	cases := map[string]struct {
		frames int
		close  bool
	}{
		"after a full queue":        {frames: 3 * wsSubBuffer},
		"after a closed connection": {frames: 40, close: true},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			ready := make(chan struct{})
			c := feedServer(t, func(ctx context.Context, conn *websocket.Conn, id string, _ int) {
				sendNumbered(ctx, conn, id, 0, tc.frames)
				if tc.close {
					_ = conn.Close(4420, "Connection TTL expired")
					return
				}
				_ = conn.Write(ctx, websocket.MessageText, []byte(`{"type":"ping"}`))
				_, _, _ = conn.Read(ctx)
				close(ready)
			})
			var lost atomic.Bool
			c.streamHeld = func() bool { return !lost.Load() }
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			got := 0
			err := c.runGenericSubscription(ctx, "u", subParams{operationName: "T", vehicleID: "v"}, func(json.RawMessage) error {
				if got == 0 {
					var ended <-chan struct{} = ready
					if tc.close {
						c.muxMu.Lock()
						ended = c.mux.doneCh
						c.muxMu.Unlock()
					}
					select {
					case <-ended:
					case <-ctx.Done():
					}
				}
				got++
				if got == before {
					lost.Store(true)
				}
				return nil
			})
			if !errors.Is(err, ErrLeaseLost) {
				t.Errorf("ended with %v, want ErrLeaseLost", err)
			}
			if got != before {
				t.Errorf("handled %d frames, want %d: none after the lease was lost", got, before)
			}
		})
	}
}
