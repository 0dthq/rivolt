package main

import (
	"context"
	"database/sql"
	"log/slog"
	"strings"

	"github.com/apohor/rivolt/internal/deployconfig"
)

// deployConfigReport is what this process records about its own settings for
// the admin site's Deploy config page: its pod name (RIVOLT_POD_ID, else the
// hostname), site, role, version and RIVOLT_* settings (deployconfig.Collect
// keeps values only for the names on deployconfig.Shown).
func deployConfigReport(getenv func(string) string, environ []string, hostname func() (string, error), r rolePlan, ver string) deployconfig.Report {
	pod := strings.TrimSpace(getenv("RIVOLT_POD_ID"))
	if pod == "" {
		if h, err := hostname(); err == nil {
			pod = h
		}
	}
	return deployconfig.Report{
		Pod:       pod,
		Site:      strings.TrimSpace(getenv("RIVOLT_SITE")),
		Role:      string(r.Role),
		Version:   ver,
		AdminOnly: r.AdminOnly,
		Demo:      r.DemoOnly,
		Vars:      deployconfig.Collect(environ),
	}
}

// writeDeployConfig records rep in the background and keeps saying the pod is
// running until stop closes, which it records as well: best effort, so a pod
// that starts before the migration that adds the table only logs it.
func writeDeployConfig(ctx context.Context, stop <-chan struct{}, plan rolePlan, d *sql.DB, rep deployconfig.Report, logger *slog.Logger) {
	if d == nil || rep.Pod == "" {
		return
	}
	plan.start("deploy_config_report", func() {
		deployconfig.KeepReporting(ctx, stop, d, rep, func(err error) { logger.Warn("deploy config report not written", "err", err.Error()) })
	})
}
