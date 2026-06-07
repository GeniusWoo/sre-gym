package config

import (
	"os"
	"strconv"
)

type Config struct {
	GRPCAddr    string
	MetricsAddr string
	DBDSN       string
	KafkaBrokers []string

	Guardrail GuardrailConfig
}

type GuardrailConfig struct {
	MaxConcurrentFaults    int
	MaxAllPods             int
	DefaultPercentCap      int
	MaxDurationSeconds     int32
	AllowedNamespacePrefix string
}

func Load() *Config {
	return &Config{
		GRPCAddr:    envOr("GRPC_ADDR", ":9090"),
		MetricsAddr: envOr("METRICS_ADDR", ":9091"),
		DBDSN:       envOr("DB_DSN", "postgres://localhost:5432/chaosrunner?sslmode=disable"),
		KafkaBrokers: []string{envOr("KAFKA_BROKERS", "localhost:9092")},
		Guardrail: GuardrailConfig{
			MaxConcurrentFaults:    envInt("GUARDRAIL_MAX_CONCURRENT", 5),
			MaxAllPods:             envInt("GUARDRAIL_MAX_ALL_PODS", 10),
			DefaultPercentCap:      envInt("GUARDRAIL_DEFAULT_PERCENT", 50),
			MaxDurationSeconds:     int32(envInt("GUARDRAIL_MAX_DURATION", 300)),
			AllowedNamespacePrefix: envOr("GUARDRAIL_NS_PREFIX", "drill-"),
		},
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}
