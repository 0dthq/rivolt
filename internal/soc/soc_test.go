package soc

import "testing"

func TestAnUnknownEndIsNoChange(t *testing.T) {
	for _, c := range [][3]float64{{80, 0, 0}, {0, 80, 0}, {0, 0, 0}, {80, 30, -50}, {30, 80, 50}} {
		if got := Change(c[0], c[1]); got != c[2] {
			t.Errorf("Change(%v, %v) = %v, want %v", c[0], c[1], got, c[2])
		}
	}
}
