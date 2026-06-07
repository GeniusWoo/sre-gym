package events

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/google/uuid"
)

type CloudEvent struct {
	SpecVersion string      `json:"specversion"`
	ID          string      `json:"id"`
	Source      string      `json:"source"`
	Type        string      `json:"type"`
	Time        string      `json:"time"`
	DrillID     string      `json:"drill_id"`
	Data        interface{} `json:"data"`
}

type Producer interface {
	Publish(ctx context.Context, topic string, event CloudEvent) error
	Close() error
}

func NewCloudEvent(source, eventType, drillID string, data interface{}) CloudEvent {
	return CloudEvent{
		SpecVersion: "1.0",
		ID:          fmt.Sprintf("evt-%s", uuid.New().String()),
		Source:      source,
		Type:        eventType,
		Time:        time.Now().UTC().Format(time.RFC3339Nano),
		DrillID:     drillID,
		Data:        data,
	}
}

func (e CloudEvent) Marshal() ([]byte, error) {
	return json.Marshal(e)
}
