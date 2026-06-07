package audit

import (
	"github.com/sre-gym/pkg/auditlog"
	"log/slog"
)

func NewLogger(logger *slog.Logger) *auditlog.Logger {
	return auditlog.New("chaos-runner", logger)
}
