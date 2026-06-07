package auditlog

import (
	"encoding/json"
	"log/slog"
	"time"
)

type Entry struct {
	Timestamp time.Time              `json:"ts"`
	DrillID   string                 `json:"drill_id"`
	Service   string                 `json:"service"`
	Action    string                 `json:"action"`
	Actor     string                 `json:"actor"`
	Target    string                 `json:"target"`
	Params    map[string]interface{} `json:"params,omitempty"`
	Result    string                 `json:"result"`
	Reason    string                 `json:"reason,omitempty"`
}

type Logger struct {
	service string
	slog    *slog.Logger
}

func New(service string, logger *slog.Logger) *Logger {
	return &Logger{service: service, slog: logger}
}

func (l *Logger) Log(entry Entry) {
	entry.Service = l.service
	if entry.Timestamp.IsZero() {
		entry.Timestamp = time.Now().UTC()
	}
	data, _ := json.Marshal(entry)
	l.slog.Info("audit", "entry", string(data))
}
