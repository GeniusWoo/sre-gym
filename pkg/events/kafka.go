package events

import (
	"context"
	"log/slog"
)

type KafkaProducer struct {
	brokers []string
	logger  *slog.Logger
}

func NewKafkaProducer(brokers []string, logger *slog.Logger) (*KafkaProducer, error) {
	return &KafkaProducer{
		brokers: brokers,
		logger:  logger,
	}, nil
}

func (p *KafkaProducer) Publish(ctx context.Context, topic string, event CloudEvent) error {
	data, err := event.Marshal()
	if err != nil {
		return err
	}
	p.logger.Info("publishing event", "topic", topic, "type", event.Type, "drill_id", event.DrillID, "size", len(data))
	// TODO: implement actual Kafka produce via segmentio/kafka-go or confluent-kafka-go
	return nil
}

func (p *KafkaProducer) Close() error {
	return nil
}
