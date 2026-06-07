package builder

import (
	"fmt"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type PodChaosBuilder struct{}

func (b *PodChaosBuilder) CRKind() string { return "PodChaos" }

func (b *PodChaosBuilder) Build(req *FaultRequest) (*unstructured.Unstructured, error) {
	actionMap := map[string]string{
		"POD_FAILURE":    "pod-failure",
		"POD_KILL":       "pod-kill",
		"CONTAINER_KILL": "container-kill",
	}
	action, ok := actionMap[req.FaultType]
	if !ok {
		return nil, fmt.Errorf("unknown pod fault type: %s", req.FaultType)
	}

	spec := map[string]interface{}{
		"action":   action,
		"mode":     modeToString(req.Mode),
		"selector": buildSelector(req),
	}

	if req.ModeValue != "" {
		spec["value"] = req.ModeValue
	}

	// pod-failure needs duration; pod-kill is instantaneous
	if action == "pod-failure" {
		spec["duration"] = fmt.Sprintf("%ds", req.DurationSeconds)
	}

	if action == "container-kill" && req.PodContainer != "" {
		spec["containerNames"] = []interface{}{req.PodContainer}
	}

	crName := fmt.Sprintf("cr-%s", req.ExperimentID[:8])

	return &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": APIVersion,
			"kind":       "PodChaos",
			"metadata": map[string]interface{}{
				"name":      crName,
				"namespace": req.TargetNamespace,
				"labels":    buildLabels(req),
			},
			"spec": spec,
		},
	}, nil
}
