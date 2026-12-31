package deployconfig

import (
	"os"
	"path/filepath"
	"testing"
)

func TestExpected(t *testing.T) {
	dir := t.TempDir()
	for name, body := range map[string]string{
		"lab.api.json":   `{"RIVOLT_SITE":"lab","RIVOLT_KEK":"never-shown","RIVOLT_EMPTY":""}`,
		"cloud.all.json": `{"RIVOLT_SITE":"cloud"}`,
		"notes.txt":      `x`,
	} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	got, err := ReadExpected(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Site != "cloud" || got[0].Role != "all" || got[1].Site != "lab" || got[1].Role != "api" {
		t.Fatalf("sites and roles: %+v", got)
	}
	lab := got[1].Vars
	if len(lab) != 2 || lab[0].Name != "RIVOLT_KEK" || lab[0].Value != nil || lab[0].State != StateSecret || lab[1].Value == nil || *lab[1].Value != "lab" {
		t.Fatalf("vars are filtered as a pod's are: %+v", lab)
	}
	if got, err := ReadExpected(filepath.Join(dir, "missing")); err != nil || len(got) != 0 {
		t.Fatalf("not mounted: %v %v", got, err)
	}
	if err := os.WriteFile(filepath.Join(dir, "lab.jobs.json"), []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadExpected(dir); err == nil {
		t.Fatal("a broken file must be an error, not a silent gap")
	}
}
