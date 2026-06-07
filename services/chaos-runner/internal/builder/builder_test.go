package builder

import (
	"testing"
)

func TestNewFaultBuilder_Network(t *testing.T) {
	for _, ft := range []string{"NETWORK_DELAY", "NETWORK_LOSS", "NETWORK_PARTITION"} {
		b, err := NewFaultBuilder(ft)
		if err != nil {
			t.Fatalf("NewFaultBuilder(%s): %v", ft, err)
		}
		if b.CRKind() != "NetworkChaos" {
			t.Errorf("expected NetworkChaos, got %s", b.CRKind())
		}
	}
}

func TestNewFaultBuilder_Pod(t *testing.T) {
	for _, ft := range []string{"POD_FAILURE", "POD_KILL", "CONTAINER_KILL"} {
		b, err := NewFaultBuilder(ft)
		if err != nil {
			t.Fatalf("NewFaultBuilder(%s): %v", ft, err)
		}
		if b.CRKind() != "PodChaos" {
			t.Errorf("expected PodChaos, got %s", b.CRKind())
		}
	}
}

func TestNewFaultBuilder_Stress(t *testing.T) {
	for _, ft := range []string{"STRESS_CPU", "STRESS_MEMORY"} {
		b, err := NewFaultBuilder(ft)
		if err != nil {
			t.Fatalf("NewFaultBuilder(%s): %v", ft, err)
		}
		if b.CRKind() != "StressChaos" {
			t.Errorf("expected StressChaos, got %s", b.CRKind())
		}
	}
}

func TestNewFaultBuilder_Unknown(t *testing.T) {
	_, err := NewFaultBuilder("UNKNOWN")
	if err == nil {
		t.Fatal("expected error for unknown fault type")
	}
}

func TestNetworkChaosBuilder_Delay(t *testing.T) {
	b := &NetworkChaosBuilder{}
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		FaultType:       "NETWORK_DELAY",
		Mode:            "one",
		DurationSeconds: 60,
		LabelSelectors:  map[string]string{"app": "payment"},
		NetworkDelay:    3000,
		NetworkJitter:   500,
	}

	cr, err := b.Build(req)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}

	if cr.GetKind() != "NetworkChaos" {
		t.Errorf("expected kind NetworkChaos, got %s", cr.GetKind())
	}
	if cr.GetNamespace() != "drill-test-abc" {
		t.Errorf("expected namespace drill-test-abc, got %s", cr.GetNamespace())
	}

	// Verify selector namespace hardcoding
	spec := cr.Object["spec"].(map[string]interface{})
	selector := spec["selector"].(map[string]interface{})
	nsList := selector["namespaces"].([]interface{})
	if len(nsList) != 1 || nsList[0] != "drill-test-abc" {
		t.Errorf("selector namespaces not hardcoded: %v", nsList)
	}

	// Verify labels
	labels := cr.GetLabels()
	if labels["sre-gym/managed-by"] != "chaos-runner" {
		t.Error("missing managed-by label")
	}
	if labels["sre-gym/drill-id"] != "drill-test-123" {
		t.Error("missing drill-id label")
	}
	if labels["sre-gym/experiment-id"] != "11111111-2222-3333-4444-555555555555" {
		t.Error("missing experiment-id label")
	}
}

func TestPodChaosBuilder_Kill(t *testing.T) {
	b := &PodChaosBuilder{}
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		FaultType:       "POD_KILL",
		Mode:            "one",
		DurationSeconds: 60,
		LabelSelectors:  map[string]string{"app": "order"},
	}

	cr, err := b.Build(req)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}

	if cr.GetKind() != "PodChaos" {
		t.Errorf("expected kind PodChaos, got %s", cr.GetKind())
	}
	spec := cr.Object["spec"].(map[string]interface{})
	if spec["action"] != "pod-kill" {
		t.Errorf("expected action pod-kill, got %s", spec["action"])
	}
	// pod-kill should not have duration
	if _, ok := spec["duration"]; ok {
		t.Error("pod-kill should not have duration")
	}
}

func TestPodChaosBuilder_Failure(t *testing.T) {
	b := &PodChaosBuilder{}
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		FaultType:       "POD_FAILURE",
		Mode:            "one",
		DurationSeconds: 120,
		LabelSelectors:  map[string]string{"app": "order"},
	}

	cr, err := b.Build(req)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}

	spec := cr.Object["spec"].(map[string]interface{})
	if spec["action"] != "pod-failure" {
		t.Errorf("expected action pod-failure, got %s", spec["action"])
	}
	if spec["duration"] != "120s" {
		t.Errorf("expected duration 120s, got %s", spec["duration"])
	}
}

func TestStressChaosBuilder_CPU(t *testing.T) {
	b := &StressChaosBuilder{}
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		FaultType:       "STRESS_CPU",
		Mode:            "all",
		DurationSeconds: 60,
		CPUWorkers:      2,
		CPULoad:         80,
	}

	cr, err := b.Build(req)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}

	if cr.GetKind() != "StressChaos" {
		t.Errorf("expected kind StressChaos, got %s", cr.GetKind())
	}
	spec := cr.Object["spec"].(map[string]interface{})
	stressors := spec["stressors"].(map[string]interface{})
	cpu := stressors["cpu"].(map[string]interface{})
	if cpu["workers"] != int64(2) {
		t.Errorf("expected 2 workers, got %v", cpu["workers"])
	}
	if cpu["load"] != int64(80) {
		t.Errorf("expected 80 load, got %v", cpu["load"])
	}
}

func TestStressChaosBuilder_Memory(t *testing.T) {
	b := &StressChaosBuilder{}
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		DrillID:         "drill-test-123",
		TargetNamespace: "drill-test-abc",
		FaultType:       "STRESS_MEMORY",
		Mode:            "one",
		DurationSeconds: 60,
		MemorySize:      "512MB",
	}

	cr, err := b.Build(req)
	if err != nil {
		t.Fatalf("Build: %v", err)
	}

	spec := cr.Object["spec"].(map[string]interface{})
	stressors := spec["stressors"].(map[string]interface{})
	mem := stressors["memory"].(map[string]interface{})
	if mem["size"] != "512MB" {
		t.Errorf("expected 512MB, got %v", mem["size"])
	}
}

func TestSelectorNamespaceHardcoded(t *testing.T) {
	req := &FaultRequest{
		ExperimentID:    "11111111-2222-3333-4444-555555555555",
		TargetNamespace: "drill-my-ns",
		LabelSelectors:  map[string]string{"app": "svc"},
	}

	sel := buildSelector(req)
	nsList := sel["namespaces"].([]interface{})
	if len(nsList) != 1 || nsList[0] != "drill-my-ns" {
		t.Errorf("expected [drill-my-ns], got %v", nsList)
	}
}
