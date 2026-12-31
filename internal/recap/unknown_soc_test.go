package recap

import (
	"strings"
	"testing"

	"github.com/apohor/rivolt/internal/charges"
	"github.com/apohor/rivolt/internal/drives"
)

func TestPromptsLeaveOutAnUnknownBatteryLevel(t *testing.T) {
	d := drives.Drive{DistanceMi: 10}
	_, recap := buildPrompt(Inputs{Drive: d, AdjacentCharges: []charges.Charge{{EndSoCPct: 80}}})
	_, eff := buildEfficiencyPrompt(EfficiencyInputs{Drive: d})
	for _, p := range []string{recap, eff} {
		if strings.Contains(p, "soc: ") || strings.Contains(p, "soc_pct:") || strings.Contains(p, "SoC:") {
			t.Errorf("prompt states a battery level it does not have:\n%s", p)
		}
	}
}
