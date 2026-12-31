//go:build integration

package api

import (
	"testing"

	"github.com/apohor/rivolt/internal/db"
)

func TestPasswordResetAccount(t *testing.T) {
	ctx, pool := openGateDB(t)
	cleanUsers(t, ctx, pool)
	for _, c := range []struct {
		addr, set string
		want      bool
	}{{"user@x.test", `role = 'user'`, true}, {"admin@x.test", `role = 'admin'`, false}, {"off@x.test", `disabled = true`, false}} {
		if _, err := pool.ExecContext(ctx, `INSERT INTO users (id, username) VALUES ($1, $2)`, db.UserIDFor(c.addr), c.addr); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.ExecContext(ctx, `UPDATE users SET `+c.set+` WHERE id = $1`, db.UserIDFor(c.addr)); err != nil {
			t.Fatal(err)
		}
		if uid, ok, err := passwordResetAccount(ctx, pool, c.addr); err != nil || ok != c.want || ok && uid != db.UserIDFor(c.addr) {
			t.Errorf("%s: %v %v %v, want %v", c.addr, uid, ok, err, c.want)
		}
	}
	if _, ok, err := passwordResetAccount(ctx, pool, "nobody@x.test"); ok || err != nil {
		t.Errorf("nobody: %v %v", ok, err)
	}
}
