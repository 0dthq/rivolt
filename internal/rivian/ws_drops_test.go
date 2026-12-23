package rivian

import (
	"encoding/json"
	"errors"
	"sync/atomic"
	"testing"
)

// A frame that finds its subscription's channel full is dropped without
// blocking the reader, and the drop is counted; frames that fit are delivered
// and not counted. The subscription ends at the first drop and takes nothing more.
func TestDeliverFrameCountsDrops(t *testing.T) {
	var drops atomic.Int64
	WSFrameDropObserver = func() { drops.Add(1) }
	defer func() { WSFrameDropObserver = nil }()

	const slots = 16
	m := &wsMux{}
	sub := &wsSub{id: "s", framesCh: make(chan json.RawMessage, slots), errCh: make(chan error, 1)}
	for i := 0; i < slots; i++ {
		if !m.deliverFrame(sub, json.RawMessage(`{}`)) {
			t.Fatalf("frame %d dropped with room in the channel", i)
		}
	}
	if drops.Load() != 0 {
		t.Fatalf("%d drops counted before the channel was full", drops.Load())
	}
	for i := 0; i < 3; i++ {
		if m.deliverFrame(sub, json.RawMessage(`{}`)) {
			t.Fatal("a frame was delivered into a full channel")
		}
	}
	if drops.Load() != 3 {
		t.Errorf("counted %d drops, want 3", drops.Load())
	}
	select {
	case err := <-sub.errCh:
		if !errors.Is(err, errWSSubBehind) {
			t.Errorf("subscription ended with %v, want errWSSubBehind", err)
		}
	default:
		t.Error("a dropped frame did not end the subscription")
	}
	<-sub.framesCh
	if m.deliverFrame(sub, json.RawMessage(`{}`)) {
		t.Error("a frame was delivered after the gap")
	}
}
