package rivian

import (
	"bytes"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"strings"
	"testing"
)

// batteryNext wraps an invented battery_state payload in a ParallaxMessages "next" frame.
func batteryNext(t *testing.T, payload []byte) json.RawMessage {
	t.Helper()
	raw, err := json.Marshal(map[string]any{"data": map[string]any{"parallaxMessages": map[string]any{
		"rvm": rvmBatteryState, "payload": base64.StdEncoding.EncodeToString(payload), "timestamp": "0",
	}}})
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func doubleField(n int, v float64) []byte {
	b := []byte{byte(n<<3 | 1)}
	return binary.LittleEndian.AppendUint64(b, math.Float64bits(v))
}

// chargeOnly is charge_state {soc, capacity} and power_output, with no temperature_state.
func chargeOnly() []byte {
	cs := append(doubleField(1, 55), doubleField(2, 100)...)
	return append(lenDelimField(1, cs), 0x20, 0x02)
}

func TestParseBatteryFrame_NoTemperatures(t *testing.T) {
	bt, err := parseBatteryFrame(batteryNext(t, chargeOnly()))
	if err != nil || bt == nil {
		t.Fatalf("frame without temperature_state was dropped: bt=%v err=%v", bt, err)
	}
	if bt.SoCPct != 55 || bt.PackKWh != 100 {
		t.Errorf("soc=%v pack=%v, want 55/100", bt.SoCPct, bt.PackKWh)
	}
	if want := "bytes=22 top=1,4 1:2/18{1:1,2:1} 4:0"; bt.Shape != want {
		t.Errorf("shape = %q, want %q", bt.Shape, want)
	}
}

func TestApplyBatteryFrame_LogsShapeOncePerVehicle(t *testing.T) {
	var logs bytes.Buffer
	m := NewStateMonitor(nil, slog.New(slog.NewTextHandler(&logs, nil)))
	bt, err := parseBatteryFrame(batteryNext(t, chargeOnly()))
	if err != nil || bt == nil {
		t.Fatalf("parse: bt=%v err=%v", bt, err)
	}
	m.applyBatteryFrame("veh-a", bt)
	m.applyBatteryFrame("veh-a", bt)
	m.applyBatteryFrame("veh-b", bt)
	if n := strings.Count(logs.String(), "parallax battery_state shape"); n != 2 {
		t.Errorf("shape lines = %d, want one per vehicle (2):\n%s", n, logs.String())
	}
}

func TestParseBatteryFrame_EmptyPayload(t *testing.T) {
	bt, err := parseBatteryFrame(batteryNext(t, nil))
	if err != nil || bt == nil || bt.Shape != "bytes=0" {
		t.Fatalf("bt=%+v err=%v, want shape bytes=0", bt, err)
	}
}

// Any bytes are safe, and nothing of a value shows: the walker is bounded and a length past the end is refused, not sliced.
func TestPayloadShape_AnyBytes(t *testing.T) {
	huge := []byte{0x0a, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01} // length near 2^64
	if _, got := payloadShape(huge); got != "bytes=11 unreadable" {
		t.Errorf("shape = %q", got)
	}
	if err := pbScan(huge, func(int, int, []byte) {}); err == nil {
		t.Error("pbScan accepted a length past the end")
	}
	deep := []byte{0x08, 0x01}
	for range 40 {
		deep = lenDelimField(1, deep)
	}
	if _, got := payloadShape(deep); len(got) > shapeMaxChars || strings.Count(got, "{") > shapeMaxDepth {
		t.Errorf("unbounded shape %q", got)
	}
	var wide []byte
	for i := range 500 {
		wide = append(wide, byte(i%15+1)<<3, 1)
	}
	if _, got := payloadShape(wide); len(got) > shapeMaxChars {
		t.Errorf("%d chars", len(got))
	}
}

func TestPayloadShape_RepeatsAndKey(t *testing.T) {
	item := func(v byte) []byte { return lenDelimField(3, []byte{0x08, v}) }
	two := append(item(1), item(2)...)
	key, text := payloadShape(two)
	if text != "bytes=8 top=3 3:2/2{1:0}x2" {
		t.Errorf("text = %q", text)
	}
	if one, _ := payloadShape(item(9)); one != key {
		t.Errorf("a repeat count changed the key: %q vs %q", one, key)
	}
}

func TestParseBatteryFrame_Outcomes(t *testing.T) {
	temps := lenDelimField(2, fixed32Field(1, 20))
	for name, c := range map[string]struct {
		payload []byte
		want    string
	}{
		"temps":      {temps, BatteryFrameTemps},
		"zero cells": {lenDelimField(2, nil), BatteryFrameZeroTemps},
		"no state":   {chargeOnly(), BatteryFrameNoState},
		"empty":      {nil, BatteryFrameEmpty},
		"garbage":    {[]byte{0xff}, BatteryFrameUnreadable},
	} {
		bt, err := parseBatteryFrame(batteryNext(t, c.payload))
		if err != nil || bt == nil || bt.Outcome != c.want {
			t.Errorf("%s: bt=%+v err=%v, want %s", name, bt, err, c.want)
		} else if (bt.Shape == "") != (c.want == BatteryFrameTemps) {
			t.Errorf("%s: shape = %q", name, bt.Shape)
		}
	}
}

// A frame that was dropped before is now counted and logged, but moves no SoC, capacity or liveness.
func TestApplyBatteryFrame_NoStateAppliesNothing(t *testing.T) {
	m := NewStateMonitor(nil, slog.New(slog.DiscardHandler))
	m.parallaxDriveDynamics = true
	m.cache["veh-a"] = &State{BatteryLevelPct: 70, BatteryCapacityKWh: 130}
	bt, _ := parseBatteryFrame(batteryNext(t, chargeOnly()))
	m.applyBatteryFrame("veh-a", bt)
	if st := m.cache["veh-a"]; st.BatteryLevelPct != 70 || st.BatteryCapacityKWh != 130 || st.PackTempAvgC != 0 {
		t.Errorf("state changed: soc=%v cap=%v", st.BatteryLevelPct, st.BatteryCapacityKWh)
	}
	if !m.lastParallaxAt["veh-a"].IsZero() {
		t.Error("counted as a live feed")
	}
}

func TestTruckGeneration(t *testing.T) {
	for want, v := range map[string]*Vehicle{
		"gen1":    {Model: "R1T", ModelYear: 2024},
		"gen2":    {Model: "R1S", ModelYear: 2025},
		"r2":      {Model: "R2", ModelYear: 2027},
		"unknown": nil,
	} {
		if got := truckGeneration(v); got != want {
			t.Errorf("truckGeneration(%+v) = %s, want %s", v, got, want)
		}
	}
}

func TestBatterySessionResult(t *testing.T) {
	refused := &wsTextError{code: accessCodeForbidden}
	for want, got := range map[string]string{
		BatterySessionFrames:   batterySessionResult(2, refused),
		BatterySessionRefused:  batterySessionResult(0, refused),
		BatterySessionError:    batterySessionResult(0, errors.New("boom")),
		BatterySessionNoFrames: batterySessionResult(0, nil),
	} {
		if got != want {
			t.Errorf("got %s, want %s", got, want)
		}
	}
}

// A long run of repeated cells hides nothing that follows it, what is left out is marked, and text is not looked into.
func TestPayloadShape_RepeatsDoNotHideAndCutsShow(t *testing.T) {
	var cells []byte
	for range 108 {
		cells = append(cells, lenDelimField(3, []byte{0x08, 0x01})...)
	}
	cells = append(cells, 0x20, 0x02)
	if _, got := payloadShape(cells); got != "bytes=434 top=3,4 3:2/2{1:0}x108 4:0" {
		t.Errorf("shape = %q", got)
	}
	var many []byte
	for i := 1; i <= 40; i++ {
		many = binary.AppendUvarint(many, uint64(i)<<3)
		many = append(many, 1)
	}
	if _, got := payloadShape(many); !strings.HasSuffix(got, " "+shapeCut) {
		t.Errorf("a cut without its mark: %q", got)
	}
	var long []byte
	for i := 1; i <= 30; i++ {
		inner := lenDelimField(i%15+1, []byte{0x08, 0x01, 0x10, 0x01, 0x18, 0x01, 0x20, 0x01})
		long = append(long, lenDelimField(i%15+1, append(lenDelimField(i%14+1, inner), byte(i%15+1)<<3, 1))...)
	}
	if _, got := payloadShape(long); len(got) != shapeMaxChars || !strings.HasSuffix(got, shapeCut) {
		t.Errorf("unmarked length cut: %q", got)
	}
	if _, got := payloadShape(lenDelimField(1, []byte("E1234"))); got != "bytes=7 top=1 1:2/5" {
		t.Errorf("text was looked into: %q", got)
	}
}

// Frames with temperatures are applied as before: temperatures and the liveness mark always, SoC and capacity with the flag.
func TestApplyBatteryFrame_Temperatures(t *testing.T) {
	temps := append(fixed32Field(1, 21), append(fixed32Field(2, 23), fixed32Field(3, 19)...)...)
	cs := append(doubleField(1, 55), doubleField(2, 100)...)
	payload := append(lenDelimField(1, cs), lenDelimField(2, temps)...)
	for _, flag := range []bool{false, true} {
		m := NewStateMonitor(nil, slog.New(slog.DiscardHandler))
		m.parallaxDriveDynamics = flag
		m.cache["veh-a"] = &State{BatteryLevelPct: 70, BatteryCapacityKWh: 130}
		bt, err := parseBatteryFrame(batteryNext(t, payload))
		if err != nil {
			t.Fatal(err)
		}
		m.applyBatteryFrame("veh-a", bt)
		st := m.cache["veh-a"]
		if st.PackTempAvgC != 21 || st.PackTempMaxC != 23 || st.PackTempMinC != 19 {
			t.Errorf("flag %v: temps %v/%v/%v", flag, st.PackTempAvgC, st.PackTempMaxC, st.PackTempMinC)
		}
		wantSoC, wantCap := 70.0, 130.0
		if flag {
			wantSoC, wantCap = 55, 100
		}
		if st.BatteryLevelPct != wantSoC || st.BatteryCapacityKWh != wantCap {
			t.Errorf("flag %v: soc %v cap %v", flag, st.BatteryLevelPct, st.BatteryCapacityKWh)
		}
		if m.lastParallaxAt["veh-a"].IsZero() {
			t.Errorf("flag %v: not counted as a live feed", flag)
		}
	}
}
