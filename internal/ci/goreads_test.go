package ci

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// A change to web/ or ios/ alone runs only the Go packages of the files listed in .github/ci/go-reads.txt (build.yml, go-shard "reads"). A test
// file that can reach those directories and is not on the list would not run there, so it turns this red. "Can reach": it names a path that
// resolves to web/, ios/ or the repository root (a walk from the root sees both), or finds the root by go.mod or git.
func TestGoTestsThatReadWebOrIOSAreListed(t *testing.T) {
	root := filepath.Join("..", "..")
	b, err := os.ReadFile(filepath.Join(root, ".github", "ci", "go-reads.txt"))
	if err != nil {
		t.Fatal(err)
	}
	listed := map[string][]string{} // test file -> what it reads
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Fields(strings.SplitN(line, "#", 2)[0])
		if len(f) == 0 {
			continue
		}
		if len(f) != 2 {
			t.Fatalf("go-reads.txt: want `web|ios|web,ios|none <test file>`, got %q", line)
		}
		listed[f[1]] = strings.Split(f[0], ",")
	}
	test := regexp.MustCompile(`(?m)^func Test[A-Za-z0-9_]*\(`)
	found := map[string]bool{}
	for _, dir := range []string{"internal", "cmd"} {
		err := filepath.WalkDir(filepath.Join(root, dir), func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || !strings.HasSuffix(p, "_test.go") {
				return err
			}
			rel, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if rel == "internal/ci/goreads_test.go" {
				return nil
			}
			src, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			if rel != "" && !strings.HasPrefix(rel, "internal/api/") && (strings.Contains(string(src), "RIVOLT_TEST_REQUEST_POOL") || strings.Contains(string(src), "requestPoolTests(")) {
				t.Errorf("%s reads the request pool switch: CI runs the pool-on pass for internal/api only (build.yml, integration-shard)", rel)
			}
			reach, err := reachesClients(path.Dir(rel), src)
			if err != nil {
				return err
			}
			if reach == "" {
				return nil
			}
			found[rel] = true
			reads, ok := listed[rel]
			if !ok {
				t.Errorf("%s names %q, so it may read web/ or ios/: add it to .github/ci/go-reads.txt (`web`, `ios`, `web,ios`, or `none` with the reason)", rel, reach)
				return nil
			}
			if !slices.Contains(reads, "none") && (!test.Match(src) || strings.HasPrefix(string(src), "//go:build")) {
				t.Errorf("%s is listed to run on a web or iPhone change but has no test that plain `go test` runs", rel)
			}
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
	}
	for f, reads := range listed {
		if !found[f] {
			t.Errorf("go-reads.txt lists %s, which names no such path: drop the line", f)
		}
		for _, r := range reads {
			if r != "web" && r != "ios" && r != "none" {
				t.Errorf("go-reads.txt: %s: unknown kind %q", f, r)
			}
		}
	}
}

// reachesClients returns the first path in a test file (in package directory dir) that resolves to web/, ios/ or the repository root.
func reachesClients(dir string, src []byte) (string, error) {
	file, err := parser.ParseFile(token.NewFileSet(), "", src, 0)
	if err != nil {
		return "", err
	}
	hit := ""
	check := func(p string) {
		if hit != "" || (p != "go.mod" && p != "--show-toplevel" && p != ".." && !strings.HasPrefix(p, "../")) {
			return
		}
		to := path.Join(dir, p)
		if p == "go.mod" || p == "--show-toplevel" || to == "." || to == "web" || to == "ios" || strings.HasPrefix(to, "web/") || strings.HasPrefix(to, "ios/") {
			hit = p
		}
	}
	ast.Inspect(file, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.CallExpr:
			sel, ok := x.Fun.(*ast.SelectorExpr)
			if !ok || sel.Sel.Name != "Join" {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); !ok || pkg.Name != "filepath" && pkg.Name != "path" {
				return true
			}
			var parts []string
			for _, a := range x.Args {
				l, ok := a.(*ast.BasicLit)
				if !ok || l.Kind != token.STRING {
					break
				}
				s, _ := strconv.Unquote(l.Value)
				parts = append(parts, s)
			}
			if len(parts) == 0 {
				return true
			}
			check(path.Join(parts...))
			return false // the parts alone ("..") mean less than the joined path
		case *ast.BasicLit:
			if x.Kind == token.STRING {
				s, _ := strconv.Unquote(x.Value)
				check(s)
			}
		}
		return true
	})
	return hit, nil
}

func TestReachesClients(t *testing.T) {
	for _, c := range []struct {
		dir, expr string
		want      bool
	}{
		{"internal/api", `os.ReadFile("../../web/index.html")`, true},
		{"internal/api", `filepath.Join("..", "..", "web", "src", "content")`, true},
		{"internal/api", `filepath.Join("..", "..", "ios", "RivoltTests", "Fixtures", name)`, true},
		{"internal/privacy", `filepath.Abs(filepath.Join("..", ".."))`, true},
		{"internal/api", `filepath.Abs("../..")`, true},
		{"internal/launch", `os.Stat(filepath.Join(dir, "go.mod"))`, true},
		{"internal/launch", `os.Stat("go.mod")`, true},
		{"cmd/rivolt", `filepath.Join("..", "..", "internal", "db", "migrations", "1.sql")`, false},
		{"internal/fence", `filepath.Walk("..", nil)`, false},
		{"internal/api", `kind := "web"`, false},
	} {
		got, err := reachesClients(c.dir, []byte("package p\nfunc f() {\n"+c.expr+"\n}"))
		if err != nil {
			t.Fatal(err)
		}
		if (got != "") != c.want {
			t.Errorf("%s in %s: %q, want reach %v", c.expr, c.dir, got, c.want)
		}
	}
}
