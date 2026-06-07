package builder

import (
	"fmt"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type StressChaosBuilder struct{}

func (b *StressChaosBuilder) CRKind() string { return "StressChaos" }

func (b *StressChaosBuilder) Build(req *FaultRequest) (*unstructured.Unstructured, error) {
	spec := map[string]interface{}{
		"mode":     modeToString(req.Mode),
		"selector": buildSelector(req),
		"duration": fmt.Sprintf("%ds", req.DurationSeconds),
	}

	if req.ModeValue != "" {
		spec["value"] = req.ModeValue
	}

	stressors := map[string]interface{}{}

	switch req.FaultType {
	case "STRESS_CPU":
		workers := req.CPUWorkers
		if workers <= 0 {
			workers = 1
		}
		load := req.CPULoad
		if load <= 0 {
			load = 100
		}
		stressors["cpu"] = map[string]interface{}{
			"workers": int64(workers),
			"load":    int64(load),
		}
	case "STRESS_MEMORY":
		size := req.MemorySize
		if size == "" {
			size = "256MB"
		}
		stressors["memory"] = map[string]interface{}{
			"workers": int64(1),
			"size":    size,
		}
	default:
		return nil, fmt.Errorf("unknown stress fault type: %s", req.FaultType)
	}

	spec["stressors"] = stressors

	crName := fmt.Sprintf("cr-%s", req.ExperimentID[:8])

	return &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": APIVersion,
			"kind":       "StressChaos",
			"metadata": map[string]interface{}{
				"name":      crName,
				"namespace": req.TargetNamespace,
				"labels":    buildLabels(req),
			},
			"spec": spec,
		},
	}, nil
}
