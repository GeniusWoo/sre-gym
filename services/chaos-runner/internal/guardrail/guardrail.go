package guardrail

import (
	"context"
	"fmt"
	"strconv"
	"strings"

	"github.com/sre-gym/chaos-runner/internal/config"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

type ActiveCounter interface {
	CountActive(ctx context.Context, namespace string) (int, error)
}

type GuardRail struct {
	config    config.GuardrailConfig
	k8s       kubernetes.Interface
	counter   ActiveCounter
}

func New(cfg config.GuardrailConfig, k8s kubernetes.Interface, counter ActiveCounter) *GuardRail {
	return &GuardRail{config: cfg, k8s: k8s, counter: counter}
}

type RejectError struct {
	Rule    string
	Message string
}

func (e *RejectError) Error() string {
	return fmt.Sprintf("guardrail rejected [%s]: %s", e.Rule, e.Message)
}

type ValidateInput struct {
	DrillID         string
	TargetNamespace string
	Mode            string
	ModeValue       string
	DurationSeconds int32
}

type ValidateResult struct {
	Mode            string
	ModeValue       string
	DurationSeconds int32
	Downgraded      bool
	DowngradeReason string
}

func (g *GuardRail) Validate(ctx context.Context, input ValidateInput) (*ValidateResult, error) {
	result := &ValidateResult{
		Mode:            input.Mode,
		ModeValue:       input.ModeValue,
		DurationSeconds: input.DurationSeconds,
	}

	// Rule 1: target namespace must have drill- prefix
	if !strings.HasPrefix(input.TargetNamespace, g.config.AllowedNamespacePrefix) {
		return nil, &RejectError{Rule: "namespace_prefix", Message: fmt.Sprintf("target namespace must have '%s' prefix", g.config.AllowedNamespacePrefix)}
	}

	// Rule 2: namespace must exist and have managed-by: sre-gym label
	ns, err := g.k8s.CoreV1().Namespaces().Get(ctx, input.TargetNamespace, metav1.GetOptions{})
	if err != nil {
		return nil, &RejectError{Rule: "namespace_exists", Message: "target namespace does not exist or is inaccessible"}
	}
	if ns.Labels["managed-by"] != "sre-gym" {
		return nil, &RejectError{Rule: "namespace_managed", Message: "target namespace is not managed by sre-gym"}
	}

	// Rule 3: drill_id must match namespace label
	if ns.Labels["sre-gym/drill-id"] != input.DrillID {
		return nil, &RejectError{Rule: "drill_id_match", Message: "drill_id does not match target namespace"}
	}

	// Rule 4: concurrent fault count limit
	active, err := g.counter.CountActive(ctx, input.TargetNamespace)
	if err != nil {
		return nil, fmt.Errorf("counting active experiments: %w", err)
	}
	if active >= g.config.MaxConcurrentFaults {
		return nil, &RejectError{Rule: "concurrent_limit", Message: fmt.Sprintf("active fault count %d reached limit %d", active, g.config.MaxConcurrentFaults)}
	}

	// Rule 5: mode=all with too many pods -> downgrade
	if input.Mode == "all" {
		podList, err := g.k8s.CoreV1().Pods(input.TargetNamespace).List(ctx, metav1.ListOptions{})
		if err == nil && len(podList.Items) > g.config.MaxAllPods {
			result.Mode = "fixed-percent"
			result.ModeValue = strconv.Itoa(g.config.DefaultPercentCap)
			result.Downgraded = true
			result.DowngradeReason = fmt.Sprintf("mode=all affects %d pods (>%d), downgraded to %d%%", len(podList.Items), g.config.MaxAllPods, g.config.DefaultPercentCap)
		}
	}

	// Rule 6: enforce max duration
	if result.DurationSeconds <= 0 || result.DurationSeconds > g.config.MaxDurationSeconds {
		result.DurationSeconds = g.config.MaxDurationSeconds
	}

	return result, nil
}
