package rivian

// A tire word on the replay truck (preview only, like the rest of the sim: the admin route exists only with SimControlsEnabled, and only a
// replay feed reads the document): the sample corpus carries no tire words, so this is how the low-tire alert can be seen on preview. It
// stays until another one replaces it; "OK" is how a warning is ended, the way a truck ends one.

import (
	"context"
	"slices"
	"strings"
	"time"
)

// SimTire is the tire word the sample truck reports: Word for Wheel, "OK" for the other three, from Since on.
type SimTire struct {
	Wheel string    `json:"wheel"`
	Word  string    `json:"word"`
	Since time.Time `json:"since"`
	// Age makes the truck's time for the word this much older than the frame: an old warning repeated, as after a reconnect.
	Age time.Duration `json:"age,omitempty"`
}

var simWheels = []string{"fl", "fr", "rl", "rr"}

// SetTire records the word the sample truck reports from now on. wheel is fl, fr, rl or rr; word is "OK" or one of the low words.
func (c *SimControl) SetTire(ctx context.Context, wheel, word string, age time.Duration) (SimTire, error) {
	if !slices.Contains(simWheels, wheel) {
		return SimTire{}, &SimRefusal{Reason: "wheel is one of " + strings.Join(simWheels, ", ")}
	}
	if word != "OK" && !tireLowWords[word] {
		return SimTire{}, &SimRefusal{Reason: "status is OK or one of " + strings.Join(TireLowWords(), ", ")}
	}
	if age < 0 {
		return SimTire{}, &SimRefusal{Reason: "the age of a word cannot be negative"}
	}
	t := SimTire{Wheel: wheel, Word: word, Since: c.now().UTC(), Age: age}
	err := c.store.Update(ctx, func(st SimState) (SimState, error) {
		st.Tire = &t
		return st, nil
	})
	return t, err
}

// putTire writes the tire words onto the frames from t.Since on.
func putTire(t *SimTire, frames []State) {
	if t == nil {
		return
	}
	for i := range frames {
		st := &frames[i]
		if st.At.Before(t.Since) {
			continue
		}
		words := [4]string{"OK", "OK", "OK", "OK"}
		var said [4]time.Time
		for w, pos := range simWheels {
			said[w] = st.At
			if pos == t.Wheel {
				words[w], said[w] = t.Word, st.At.Add(-t.Age)
			}
		}
		st.TirePressureStatusFL, st.TirePressureStatusFR, st.TirePressureStatusRL, st.TirePressureStatusRR = words[0], words[1], words[2], words[3]
		st.TireStatusAt = said
	}
}
