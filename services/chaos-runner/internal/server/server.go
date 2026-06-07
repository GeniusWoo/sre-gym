package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"
	"github.com/sre-gym/chaos-runner/internal/builder"
	"github.com/sre-gym/chaos-runner/internal/guardrail"
	"github.com/sre-gym/chaos-runner/internal/manager"
	"github.com/sre-gym/chaos-runner/internal/repo"
	"github.com/sre-gym/pkg/auditlog"
	"github.com/sre-gym/pkg/events"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/health"
	healthpb "google.golang.org/grpc/health/grpc_health_v1"
	"google.golang.org/grpc/reflection"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

var (
	injectTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{Name: "sregym_chaos_inject_total", Help: "Total fault injections"},
		[]string{"fault_type", "result"},
	)
	activeExperiments = prometheus.NewGaugeVec(
		prometheus.GaugeOpts{Name: "sregym_chaos_active_experiments", Help: "Active experiments"},
		[]string{"namespace"},
	)
	guardrailRejectTotal = prometheus.NewCounterVec(
		prometheus.CounterOpts{Name: "sregym_chaos_guardrail_reject_total", Help: "Guardrail rejections"},
		[]string{"rule"},
	)
)

func init() {
	prometheus.MustRegister(injectTotal, activeExperiments, guardrailRejectTotal)
}

type ChaosRunnerServer struct {
	guard    *guardrail.GuardRail
	mgr      *manager.ExperimentManager
	repo     *repo.ExperimentRepo
	producer events.Producer
	audit    *auditlog.Logger
	logger   *slog.Logger
}

func New(
	guard *guardrail.GuardRail,
	mgr *manager.ExperimentManager,
	repo *repo.ExperimentRepo,
	producer events.Producer,
	audit *auditlog.Logger,
	logger *slog.Logger,
) *ChaosRunnerServer {
	return &ChaosRunnerServer{
		guard:    guard,
		mgr:      mgr,
		repo:     repo,
		producer: producer,
		audit:    audit,
		logger:   logger,
	}
}

func (s *ChaosRunnerServer) RegisterGRPC(srv *grpc.Server) {
	RegisterChaosRunnerServiceServer(srv, s)
	healthSrv := health.NewServer()
	healthpb.RegisterHealthServer(srv, healthSrv)
	healthSrv.SetServingStatus("chaos-runner", healthpb.HealthCheckResponse_SERVING)
	reflection.Register(srv)
}

type InjectFaultRequest struct {
	DrillID         string
	TargetNamespace string
	FaultType       string
	RequestedBy     string
	Mode            string
	ModeValue       string
	DurationSeconds int32
	LabelSelectors  map[string]string
	Pods            []string
	NetworkDelay    int32
	NetworkJitter   int32
	NetworkLoss     float64
	NetworkPorts    []int32
	NetworkDir      string
	PodContainer    string
	CPUWorkers      int32
	CPULoad         int32
	MemorySize      string
}

type InjectFaultResponse struct {
	ExperimentID string
	CRName       string
	Status       string
	RejectReason string
}

func (s *ChaosRunnerServer) InjectFault(ctx context.Context, req *InjectFaultRequest) (*InjectFaultResponse, error) {
	// Validate through guardrails
	vResult, err := s.guard.Validate(ctx, guardrail.ValidateInput{
		DrillID:         req.DrillID,
		TargetNamespace: req.TargetNamespace,
		Mode:            req.Mode,
		ModeValue:       req.ModeValue,
		DurationSeconds: req.DurationSeconds,
	})

	var rejectErr *guardrail.RejectError
	if errors.As(err, &rejectErr) {
		guardrailRejectTotal.WithLabelValues(rejectErr.Rule).Inc()
		injectTotal.WithLabelValues(req.FaultType, "rejected").Inc()
		s.audit.Log(auditlog.Entry{
			DrillID: req.DrillID,
			Action:  "inject_fault",
			Actor:   req.RequestedBy,
			Target:  req.TargetNamespace,
			Result:  "rejected",
			Reason:  rejectErr.Message,
		})
		return &InjectFaultResponse{
			Status:       "rejected",
			RejectReason: rejectErr.Message,
		}, nil
	}
	if err != nil {
		injectTotal.WithLabelValues(req.FaultType, "error").Inc()
		return nil, status.Errorf(codes.Internal, "guardrail validation: %v", err)
	}

	expID := uuid.New().String()

	fb, err := builder.NewFaultBuilder(req.FaultType)
	if err != nil {
		return nil, status.Errorf(codes.InvalidArgument, "%v", err)
	}

	buildReq := &builder.FaultRequest{
		ExperimentID:    expID,
		DrillID:         req.DrillID,
		TargetNamespace: req.TargetNamespace,
		FaultType:       req.FaultType,
		Mode:            vResult.Mode,
		ModeValue:       vResult.ModeValue,
		DurationSeconds: vResult.DurationSeconds,
		LabelSelectors:  req.LabelSelectors,
		Pods:            req.Pods,
		NetworkDelay:    req.NetworkDelay,
		NetworkJitter:   req.NetworkJitter,
		NetworkLoss:     req.NetworkLoss,
		NetworkPorts:    req.NetworkPorts,
		NetworkDir:      req.NetworkDir,
		PodContainer:    req.PodContainer,
		CPUWorkers:      req.CPUWorkers,
		CPULoad:         req.CPULoad,
		MemorySize:      req.MemorySize,
	}

	cr, err := fb.Build(buildReq)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "building CR: %v", err)
	}

	crName := cr.GetName()
	now := time.Now().UTC()
	endsAt := now.Add(time.Duration(vResult.DurationSeconds) * time.Second)

	selectorJSON, _ := json.Marshal(req.LabelSelectors)
	paramsJSON, _ := json.Marshal(map[string]interface{}{
		"fault_type": req.FaultType,
		"network":    map[string]interface{}{"delay_ms": req.NetworkDelay, "jitter_ms": req.NetworkJitter, "loss": req.NetworkLoss},
		"stress":     map[string]interface{}{"cpu_workers": req.CPUWorkers, "cpu_load": req.CPULoad, "memory_size": req.MemorySize},
	})

	exp := &repo.Experiment{
		ID:              expID,
		DrillID:         req.DrillID,
		TargetNamespace: req.TargetNamespace,
		FaultType:       req.FaultType,
		CRKind:          fb.CRKind(),
		CRName:          crName,
		Selector:        selectorJSON,
		FaultParams:     paramsJSON,
		Phase:           "Injecting",
		DurationSeconds: int(vResult.DurationSeconds),
		RequestedBy:     req.RequestedBy,
		StartedAt:       now,
		EndsAt:          endsAt,
	}

	if err := s.repo.Create(ctx, exp); err != nil {
		return nil, status.Errorf(codes.Internal, "saving experiment: %v", err)
	}

	if err := s.mgr.ApplyCR(ctx, cr); err != nil {
		s.repo.UpdatePhase(ctx, expID, "Failed")
		injectTotal.WithLabelValues(req.FaultType, "failed").Inc()
		return nil, status.Errorf(codes.Internal, "applying CR: %v", err)
	}

	injectTotal.WithLabelValues(req.FaultType, "success").Inc()
	activeExperiments.WithLabelValues(req.TargetNamespace).Inc()

	s.audit.Log(auditlog.Entry{
		DrillID: req.DrillID,
		Action:  "inject_fault",
		Actor:   req.RequestedBy,
		Target:  fmt.Sprintf("%s/%s", req.TargetNamespace, crName),
		Params:  map[string]interface{}{"fault_type": req.FaultType, "duration": vResult.DurationSeconds},
		Result:  "success",
	})

	if s.producer != nil {
		evt := events.NewCloudEvent("chaos-runner", "chaos.injected", req.DrillID, map[string]interface{}{
			"experiment_id":    expID,
			"fault_type":       req.FaultType,
			"target_namespace": req.TargetNamespace,
			"started_at":       now.Format(time.RFC3339),
			"ends_at":          endsAt.Format(time.RFC3339),
		})
		if err := s.producer.Publish(ctx, "sre-gym.chaos", evt); err != nil {
			s.logger.Warn("failed to publish chaos.injected event", "err", err)
		}
	}

	resp := &InjectFaultResponse{
		ExperimentID: expID,
		CRName:       crName,
		Status:       "injected",
	}
	if vResult.Downgraded {
		resp.RejectReason = vResult.DowngradeReason
	}
	return resp, nil
}

type RecoverFaultRequest struct {
	ExperimentID string
	RequestedBy  string
}

type RecoverFaultResponse struct {
	Success bool
	Message string
}

func (s *ChaosRunnerServer) RecoverFault(ctx context.Context, req *RecoverFaultRequest) (*RecoverFaultResponse, error) {
	exp, err := s.repo.GetByID(ctx, req.ExperimentID)
	if err != nil {
		return nil, status.Errorf(codes.NotFound, "experiment not found: %v", err)
	}

	if err := s.mgr.DeleteCR(ctx, exp.TargetNamespace, exp.CRKind, exp.CRName); err != nil {
		s.logger.Warn("CR deletion failed (may already be gone)", "err", err)
	}

	if err := s.repo.MarkFinished(ctx, req.ExperimentID); err != nil {
		return nil, status.Errorf(codes.Internal, "marking finished: %v", err)
	}

	activeExperiments.WithLabelValues(exp.TargetNamespace).Dec()

	s.audit.Log(auditlog.Entry{
		DrillID: exp.DrillID,
		Action:  "recover_fault",
		Actor:   req.RequestedBy,
		Target:  fmt.Sprintf("%s/%s", exp.TargetNamespace, exp.CRName),
		Result:  "success",
	})

	if s.producer != nil {
		evt := events.NewCloudEvent("chaos-runner", "chaos.recovered", exp.DrillID, map[string]interface{}{
			"experiment_id": req.ExperimentID,
			"recovered_at":  time.Now().UTC().Format(time.RFC3339),
			"trigger":       "manual",
		})
		s.producer.Publish(ctx, "sre-gym.chaos", evt)
	}

	return &RecoverFaultResponse{Success: true, Message: "recovered"}, nil
}

type RecoverAllRequest struct {
	DrillID     string
	RequestedBy string
}

type RecoverAllResponse struct {
	RecoveredCount int32
	Message        string
}

func (s *ChaosRunnerServer) RecoverAll(ctx context.Context, req *RecoverAllRequest) (*RecoverAllResponse, error) {
	count, err := s.mgr.DeleteByDrillID(ctx, req.DrillID)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "recovering all: %v", err)
	}

	s.audit.Log(auditlog.Entry{
		DrillID: req.DrillID,
		Action:  "recover_all",
		Actor:   req.RequestedBy,
		Params:  map[string]interface{}{"recovered_count": count},
		Result:  "success",
	})

	return &RecoverAllResponse{
		RecoveredCount: int32(count),
		Message:        fmt.Sprintf("recovered %d experiments", count),
	}, nil
}

type GetStatusRequest struct {
	ExperimentID string
}

func (s *ChaosRunnerServer) GetExperimentStatus(ctx context.Context, req *GetStatusRequest) (*ExperimentStatusResponse, error) {
	exp, err := s.repo.GetByID(ctx, req.ExperimentID)
	if err != nil {
		return nil, status.Errorf(codes.NotFound, "experiment not found")
	}

	return &ExperimentStatusResponse{
		ExperimentID: exp.ID,
		Phase:        exp.Phase,
		AffectedPods: int32(exp.AffectedPods),
		StartedAt:    timestamppb.New(exp.StartedAt),
		EndsAt:       timestamppb.New(exp.EndsAt),
	}, nil
}

type ExperimentStatusResponse struct {
	ExperimentID string
	Phase        string
	AffectedPods int32
	StartedAt    *timestamppb.Timestamp
	EndsAt       *timestamppb.Timestamp
}

type ListExperimentsRequest struct {
	DrillID     string
	PhaseFilter string
}

type ListExperimentsResponse struct {
	Experiments []*ExperimentStatusResponse
}

func (s *ChaosRunnerServer) ListExperiments(ctx context.Context, req *ListExperimentsRequest) (*ListExperimentsResponse, error) {
	exps, err := s.repo.ListByDrill(ctx, req.DrillID, req.PhaseFilter)
	if err != nil {
		return nil, status.Errorf(codes.Internal, "listing experiments: %v", err)
	}

	result := make([]*ExperimentStatusResponse, len(exps))
	for i, exp := range exps {
		result[i] = &ExperimentStatusResponse{
			ExperimentID: exp.ID,
			Phase:        exp.Phase,
			AffectedPods: int32(exp.AffectedPods),
			StartedAt:    timestamppb.New(exp.StartedAt),
			EndsAt:       timestamppb.New(exp.EndsAt),
		}
	}

	return &ListExperimentsResponse{Experiments: result}, nil
}

// RegisterChaosRunnerServiceServer is a placeholder for the generated gRPC registration.
// In production, this would be generated by protoc-gen-go-grpc from chaos_runner.proto.
func RegisterChaosRunnerServiceServer(_ *grpc.Server, _ *ChaosRunnerServer) {}
