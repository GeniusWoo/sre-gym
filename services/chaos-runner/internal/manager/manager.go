package manager

import (
	"context"
	"fmt"
	"log/slog"
	"time"

	"github.com/sre-gym/chaos-runner/internal/repo"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/dynamic/dynamicinformer"
)

var chaosGVRs = map[string]schema.GroupVersionResource{
	"NetworkChaos": {Group: "chaos-mesh.org", Version: "v1alpha1", Resource: "networkchaos"},
	"PodChaos":     {Group: "chaos-mesh.org", Version: "v1alpha1", Resource: "podchaos"},
	"StressChaos":  {Group: "chaos-mesh.org", Version: "v1alpha1", Resource: "stresschaos"},
}

type ExperimentManager struct {
	dynClient   dynamic.Interface
	repo        *repo.ExperimentRepo
	maxDuration int32
	logger      *slog.Logger
}

func New(dynClient dynamic.Interface, r *repo.ExperimentRepo, maxDuration int32, logger *slog.Logger) *ExperimentManager {
	return &ExperimentManager{
		dynClient:   dynClient,
		repo:        r,
		maxDuration: maxDuration,
		logger:      logger,
	}
}

func (m *ExperimentManager) ApplyCR(ctx context.Context, cr *unstructured.Unstructured) error {
	kind := cr.GetKind()
	gvr, ok := chaosGVRs[kind]
	if !ok {
		return fmt.Errorf("unknown CR kind: %s", kind)
	}
	ns := cr.GetNamespace()
	_, err := m.dynClient.Resource(gvr).Namespace(ns).Create(ctx, cr, metav1.CreateOptions{})
	return err
}

func (m *ExperimentManager) DeleteCR(ctx context.Context, namespace, kind, name string) error {
	gvr, ok := chaosGVRs[kind]
	if !ok {
		return fmt.Errorf("unknown CR kind: %s", kind)
	}
	return m.dynClient.Resource(gvr).Namespace(namespace).Delete(ctx, name, metav1.DeleteOptions{})
}

func (m *ExperimentManager) DeleteByDrillID(ctx context.Context, drillID string) (int, error) {
	exps, err := m.repo.FindActiveByDrill(ctx, drillID)
	if err != nil {
		return 0, err
	}
	count := 0
	for _, exp := range exps {
		if err := m.DeleteCR(ctx, exp.TargetNamespace, exp.CRKind, exp.CRName); err != nil {
			m.logger.Warn("failed to delete CR", "cr", exp.CRName, "err", err)
			continue
		}
		if err := m.repo.MarkFinished(ctx, exp.ID); err != nil {
			m.logger.Warn("failed to mark finished", "exp_id", exp.ID, "err", err)
		}
		count++
	}
	return count, nil
}

func (m *ExperimentManager) StartWatcher(ctx context.Context) {
	tweakFunc := func(opts *metav1.ListOptions) {
		opts.LabelSelector = "sre-gym/managed-by=chaos-runner"
	}

	factory := dynamicinformer.NewFilteredDynamicSharedInformerFactory(
		m.dynClient, 30*time.Second, metav1.NamespaceAll, tweakFunc,
	)

	for kind, gvr := range chaosGVRs {
		informer := factory.ForResource(gvr).Informer()
		informer.AddEventHandler(cache.ResourceEventHandlerFuncs{
			UpdateFunc: func(_, newObj interface{}) {
				cr, ok := newObj.(*unstructured.Unstructured)
				if !ok {
					return
				}
				expID := cr.GetLabels()["sre-gym/experiment-id"]
				if expID == "" {
					return
				}
				phase := extractPhase(cr)
				if err := m.repo.UpdatePhase(ctx, expID, phase); err != nil {
					m.logger.Warn("failed to update phase", "exp_id", expID, "err", err)
				}
			},
			DeleteFunc: func(obj interface{}) {
				cr, ok := obj.(*unstructured.Unstructured)
				if !ok {
					tombstone, ok := obj.(cache.DeletedFinalStateUnknown)
					if !ok {
						return
					}
					cr, ok = tombstone.Obj.(*unstructured.Unstructured)
					if !ok {
						return
					}
				}
				expID := cr.GetLabels()["sre-gym/experiment-id"]
				if expID == "" {
					return
				}
				if err := m.repo.MarkFinished(ctx, expID); err != nil {
					m.logger.Warn("failed to mark finished", "exp_id", expID, "err", err)
				}
			},
		})
		m.logger.Info("starting watcher", "kind", kind)
	}

	factory.Start(ctx.Done())
	factory.WaitForCacheSync(ctx.Done())
}

func (m *ExperimentManager) ReapStaleExperiments(ctx context.Context) {
	bufferSeconds := 60
	stale, err := m.repo.FindRunningOlderThan(ctx, int(m.maxDuration)+bufferSeconds)
	if err != nil {
		m.logger.Error("failed to find stale experiments", "err", err)
		return
	}
	for _, exp := range stale {
		m.logger.Warn("reaping stale experiment", "exp_id", exp.ID, "cr", exp.CRName)
		if err := m.DeleteCR(ctx, exp.TargetNamespace, exp.CRKind, exp.CRName); err != nil {
			m.logger.Warn("failed to delete stale CR", "cr", exp.CRName, "err", err)
		}
		if err := m.repo.MarkFinished(ctx, exp.ID); err != nil {
			m.logger.Warn("failed to mark reaped", "exp_id", exp.ID, "err", err)
		}
	}
}

func (m *ExperimentManager) StartReaper(ctx context.Context) {
	ticker := time.NewTicker(1 * time.Minute)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.ReapStaleExperiments(ctx)
		}
	}
}

func extractPhase(cr *unstructured.Unstructured) string {
	conditions, found, _ := unstructured.NestedSlice(cr.Object, "status", "conditions")
	if !found || len(conditions) == 0 {
		return "Injecting"
	}
	for _, c := range conditions {
		cond, ok := c.(map[string]interface{})
		if !ok {
			continue
		}
		if cond["type"] == "AllInjected" && cond["status"] == "True" {
			return "Running"
		}
		if cond["type"] == "AllRecovered" && cond["status"] == "True" {
			return "Finished"
		}
	}
	return "Injecting"
}
