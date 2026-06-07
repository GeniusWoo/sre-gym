package guardrail

import (
	"context"
	"testing"

	"github.com/sre-gym/chaos-runner/internal/config"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
)

type mockCounter struct {
	count int
}

func (m *mockCounter) CountActive(_ context.Context, _ string) (int, error) {
	return m.count, nil
}

func defaultConfig() config.GuardrailConfig {
	return config.GuardrailConfig{
		MaxConcurrentFaults:    5,
		MaxAllPods:             10,
		DefaultPercentCap:      50,
		MaxDurationSeconds:     300,
		AllowedNamespacePrefix: "drill-",
	}
}

func drillNamespace(name, drillID string) *corev1.Namespace {
	return &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name: name,
			Labels: map[string]string{
				"managed-by":       "sre-gym",
				"sre-gym/drill-id": drillID,
			},
		},
	}
}

func TestRule1_NamespacePrefix(t *testing.T) {
	k8s := fake.NewSimpleClientset()
	g := New(defaultConfig(), k8s, &mockCounter{})

	_, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "production",
		DurationSeconds: 60,
	})

	if err == nil {
		t.Fatal("expected rejection for non-drill namespace")
	}
	re, ok := err.(*RejectError)
	if !ok {
		t.Fatalf("expected RejectError, got %T", err)
	}
	if re.Rule != "namespace_prefix" {
		t.Errorf("expected rule 'namespace_prefix', got %q", re.Rule)
	}
}

func TestRule2_NamespaceMustExist(t *testing.T) {
	k8s := fake.NewSimpleClientset()
	g := New(defaultConfig(), k8s, &mockCounter{})

	_, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-nonexistent",
		DurationSeconds: 60,
	})

	if err == nil {
		t.Fatal("expected rejection for nonexistent namespace")
	}
	re, ok := err.(*RejectError)
	if !ok {
		t.Fatalf("expected RejectError, got %T", err)
	}
	if re.Rule != "namespace_exists" {
		t.Errorf("expected rule 'namespace_exists', got %q", re.Rule)
	}
}

func TestRule2_NamespaceMustBeManagedBySreGym(t *testing.T) {
	ns := &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{
			Name:   "drill-test-abc",
			Labels: map[string]string{"managed-by": "other"},
		},
	}
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{})

	_, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		DurationSeconds: 60,
	})

	if err == nil {
		t.Fatal("expected rejection for non-sre-gym namespace")
	}
	re, ok := err.(*RejectError)
	if !ok {
		t.Fatalf("expected RejectError, got %T", err)
	}
	if re.Rule != "namespace_managed" {
		t.Errorf("expected rule 'namespace_managed', got %q", re.Rule)
	}
}

func TestRule3_DrillIDMustMatch(t *testing.T) {
	ns := drillNamespace("drill-test-abc", "drill-other-999")
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{})

	_, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		DurationSeconds: 60,
	})

	if err == nil {
		t.Fatal("expected rejection for drill_id mismatch")
	}
	re, ok := err.(*RejectError)
	if !ok {
		t.Fatalf("expected RejectError, got %T", err)
	}
	if re.Rule != "drill_id_match" {
		t.Errorf("expected rule 'drill_id_match', got %q", re.Rule)
	}
}

func TestRule4_ConcurrentLimit(t *testing.T) {
	ns := drillNamespace("drill-test-abc", "drill-test-123")
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{count: 5})

	_, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		DurationSeconds: 60,
	})

	if err == nil {
		t.Fatal("expected rejection for concurrent limit")
	}
	re, ok := err.(*RejectError)
	if !ok {
		t.Fatalf("expected RejectError, got %T", err)
	}
	if re.Rule != "concurrent_limit" {
		t.Errorf("expected rule 'concurrent_limit', got %q", re.Rule)
	}
}

func TestRule6_MaxDurationCap(t *testing.T) {
	ns := drillNamespace("drill-test-abc", "drill-test-123")
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{})

	result, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		DurationSeconds: 9999,
	})

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.DurationSeconds != 300 {
		t.Errorf("expected duration capped to 300, got %d", result.DurationSeconds)
	}
}

func TestRule6_ZeroDurationCapped(t *testing.T) {
	ns := drillNamespace("drill-test-abc", "drill-test-123")
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{})

	result, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		DurationSeconds: 0,
	})

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.DurationSeconds != 300 {
		t.Errorf("expected duration capped to 300, got %d", result.DurationSeconds)
	}
}

func TestValidRequest(t *testing.T) {
	ns := drillNamespace("drill-test-abc", "drill-test-123")
	k8s := fake.NewSimpleClientset(ns)
	g := New(defaultConfig(), k8s, &mockCounter{})

	result, err := g.Validate(context.Background(), ValidateInput{
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		Mode:            "one",
		DurationSeconds: 120,
	})

	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if result.DurationSeconds != 120 {
		t.Errorf("expected duration 120, got %d", result.DurationSeconds)
	}
	if result.Downgraded {
		t.Error("should not be downgraded")
	}
}
