package main

import (
	"context"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/sre-gym/chaos-runner/internal/audit"
	"github.com/sre-gym/chaos-runner/internal/config"
	"github.com/sre-gym/chaos-runner/internal/guardrail"
	"github.com/sre-gym/chaos-runner/internal/manager"
	"github.com/sre-gym/chaos-runner/internal/repo"
	"github.com/sre-gym/chaos-runner/internal/server"
	"github.com/sre-gym/pkg/events"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/sre-gym/pkg/observability"
	"google.golang.org/grpc"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	slog.SetDefault(logger)

	cfg := config.Load()

	ctx, cancel := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer cancel()

	// Database
	pool, err := pgxpool.New(ctx, cfg.DBDSN)
	if err != nil {
		logger.Error("failed to connect to database", "err", err)
		os.Exit(1)
	}
	defer pool.Close()

	// K8s clients
	restCfg, err := rest.InClusterConfig()
	if err != nil {
		logger.Error("failed to get in-cluster config", "err", err)
		os.Exit(1)
	}

	k8sClient, err := kubernetes.NewForConfig(restCfg)
	if err != nil {
		logger.Error("failed to create k8s client", "err", err)
		os.Exit(1)
	}

	dynClient, err := dynamic.NewForConfig(restCfg)
	if err != nil {
		logger.Error("failed to create dynamic client", "err", err)
		os.Exit(1)
	}

	// Event producer
	producer, err := events.NewKafkaProducer(cfg.KafkaBrokers, logger)
	if err != nil {
		logger.Error("failed to create event producer", "err", err)
		os.Exit(1)
	}
	defer producer.Close()

	// Components
	expRepo := repo.New(pool)
	auditLogger := audit.NewLogger(logger)
	guard := guardrail.New(cfg.Guardrail, k8sClient, expRepo)
	mgr := manager.New(dynClient, expRepo, cfg.Guardrail.MaxDurationSeconds, logger)

	// Start background tasks
	go mgr.StartWatcher(ctx)
	go mgr.StartReaper(ctx)

	// Metrics server
	go func() {
		if err := observability.ServeMetrics(cfg.MetricsAddr, prometheus.DefaultGatherer); err != nil {
			logger.Error("metrics server failed", "err", err)
		}
	}()

	// gRPC server
	grpcServer := grpc.NewServer()
	svc := server.New(guard, mgr, expRepo, producer, auditLogger, logger)
	svc.RegisterGRPC(grpcServer)

	lis, err := net.Listen("tcp", cfg.GRPCAddr)
	if err != nil {
		logger.Error("failed to listen", "addr", cfg.GRPCAddr, "err", err)
		os.Exit(1)
	}

	logger.Info("chaos-runner starting", "grpc", cfg.GRPCAddr, "metrics", cfg.MetricsAddr)

	go func() {
		<-ctx.Done()
		logger.Info("shutting down")
		grpcServer.GracefulStop()
	}()

	if err := grpcServer.Serve(lis); err != nil {
		logger.Error("grpc server failed", "err", err)
		os.Exit(1)
	}

}
