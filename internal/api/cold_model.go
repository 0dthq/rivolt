package api

import (
	"math"
	"slices"
	"sort"
)

// The figure at a temperature is what the truck's usual drive would use there, from a small model fitted on its own drives:
// ln(energy per mile) moves with 1/speed (heating, cooling and electronics run for longer per mile when slow), speed² (air
// drag), 1/trip length (warming up is paid once a trip), the degrees below 20 °C (per mile, and per trip for the warm-up) and
// the degrees above 25 °C (air conditioning). No slope is allowed below zero, so away from 20 to 25 °C the figure never gets
// better as the weather gets further from it. Comparing raw drives instead let a week of long highway runs in the cold show more
// range at 0° than at 10°. The band is the middle half of the drives' own scatter around the model.

const (
	coldMinSpeedMph = 5.0
	coldTerms       = 6
	// coldPriorDrives is how many drives' worth of weight the shared shape has against a truck's own fit.
	coldPriorDrives = 100.0
	coldBelowC      = 20.0
	coldAboveC      = 25.0
)

var (
	// coldSharedShape and coldSharedSpread are aggregate coefficients of the model over many drives (no drive or truck in them):
	// the shape a truck with little history gets, and the average spread of the terms per drive, which sets how hard it pulls.
	coldSharedShape  = [coldTerms]float64{1.417, 0.105, 0.591, 0.030, 0.797, 0.046}
	coldSharedSpread = [coldTerms][coldTerms]float64{
		{0.0113296, -0.1378426, 0.0027559, -0.0079288, 0.0014612, -0.0014782},
		{-0.1378426, 5.9688245, -0.2520522, 0.5415374, -0.0960433, -0.1959748},
		{0.0027559, -0.2520522, 0.0307714, -0.0287890, 0.0133922, 0.0073609},
		{-0.0079288, 0.5415374, -0.0287890, 6.0788945, 0.2210922, -0.7944409},
		{0.0014612, -0.0960433, 0.0133922, 0.2210922, 0.0296610, -0.0215906},
		{-0.0014782, -0.1959748, 0.0073609, -0.7944409, -0.0215906, 1.0281316},
	}
)

type coldModel struct {
	slope [coldTerms]float64
	// speed, speed² and trip-length terms of the truck's usual drive
	usual [3]float64
	// level and half are the median and half the middle-half width of ln(energy per mile) left over after the slopes.
	level, half float64
	all         coldBand // what the model was fitted on
}

func coldFeatures(speedMph, miles, tempC float64) [coldTerms]float64 {
	v := max(speedMph, coldMinSpeedMph)
	cold := max(coldBelowC-tempC, 0) / 10
	return [coldTerms]float64{1 / v, (v / 50) * (v / 50), 1 / miles, cold, cold / miles, max(tempC-coldAboveC, 0) / 10}
}

// coldSlopes is the truck's own fit, pulled toward the shared shape.
func coldSlopes(ds []coldDrive) [coldTerms]float64 {
	var mean [coldTerms]float64
	var miles, y float64
	for _, d := range ds {
		miles += d.Mi
		y -= d.Mi * math.Log(d.Eff)
		for k, f := range coldFeatures(d.Mph, d.Mi, d.TempC) {
			mean[k] += d.Mi * f
		}
	}
	for k := range mean {
		mean[k] /= miles
	}
	y /= miles
	var a [coldTerms][coldTerms + 1]float64
	for i := range coldTerms {
		for j := range coldTerms {
			a[i][j] = coldPriorDrives * coldSharedSpread[i][j]
			a[i][coldTerms] += coldPriorDrives * coldSharedSpread[i][j] * coldSharedShape[j]
		}
	}
	for _, d := range ds {
		f, dy := coldFeatures(d.Mph, d.Mi, d.TempC), -math.Log(d.Eff)-y
		for i := range coldTerms {
			fi := f[i] - mean[i]
			for j := range coldTerms {
				a[i][j] += d.Mi * fi * (f[j] - mean[j])
			}
			a[i][coldTerms] += d.Mi * fi * dy
		}
	}
	for i := range coldTerms { // Gauss-Jordan; the shared spread keeps the matrix positive definite
		for r := range coldTerms {
			if r == i {
				continue
			}
			m := a[r][i] / a[i][i]
			for c := i; c <= coldTerms; c++ {
				a[r][c] -= m * a[i][c]
			}
		}
	}
	var out [coldTerms]float64
	for i := range coldTerms {
		out[i] = max(a[i][coldTerms]/a[i][i], 0) // none of the six can save energy
	}
	return out
}

func newColdModel(ds []coldDrive) coldModel {
	var m coldModel
	if len(ds) == 0 {
		return m
	}
	m.slope = coldSlopes(ds)
	m.all = coldBand{Drives: len(ds), LoC: ds[0].TempC, HiC: ds[0].TempC}
	left := make([]coldValue, len(ds))
	vals := [3][]float64{}
	for i, d := range ds {
		f, y := coldFeatures(d.Mph, d.Mi, d.TempC), -math.Log(d.Eff)
		for k := range f {
			y -= m.slope[k] * f[k]
		}
		for k := range vals {
			vals[k] = append(vals[k], f[k])
		}
		left[i] = coldValue{v: y, mi: d.Mi}
		m.all.Miles += d.Mi
		m.all.LoC, m.all.HiC = min(m.all.LoC, d.TempC), max(m.all.HiC, d.TempC)
	}
	for k := range vals {
		slices.Sort(vals[k])
		m.usual[k] = (vals[k][(len(ds)-1)/2] + vals[k][len(ds)/2]) / 2
	}
	sort.Slice(left, func(i, j int) bool { return left[i].v < left[j].v })
	m.level = coldQuantile(left, 0.5)
	m.half = (coldQuantile(left, 0.75) - coldQuantile(left, 0.25)) / 2
	return m
}

// band is the efficiency band at tempC, or Insufficient without enough drives near it: nothing is said past what was driven.
func (m coldModel) band(ds []coldDrive, tempC float64) coldBand {
	if !coldNear(ds, tempC) {
		return coldBand{Insufficient: true}
	}
	cold := max(coldBelowC-tempC, 0) / 10
	y := m.level + m.slope[0]*m.usual[0] + m.slope[1]*m.usual[1] + m.slope[2]*m.usual[2] +
		cold*(m.slope[3]+m.slope[4]*m.usual[2]) + m.slope[5]*max(tempC-coldAboveC, 0)/10
	b := m.all
	b.EffLow, b.EffHigh = math.Exp(-y-m.half), math.Exp(-y+m.half)
	return b
}
