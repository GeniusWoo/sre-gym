package builder

import (
	"fmt"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

type NetworkChaosBuilder struct{}

func (b *NetworkChaosBuilder) CRKind() string { return "NetworkChaos" }

func (b *NetworkChaosBuilder) Build(req *FaultRequest) (*unstructured.Unstructured, error) {
	actionMap := map[string]string{
		"NETWORK_DELAY":     "delay",
		"NETWORK_LOSS":      "loss",
		"NETWORK_PARTITION": "partition",
	}
	action, ok := actionMap[req.FaultType]
	if !ok {
		return nil, fmt.Errorf("unknown network fault type: %s", req.FaultType)
	}

	dir := req.NetworkDir
	if dir == "" {
		dir = "to"
	}

	spec := map[string]interface{}{
		"action":    action,
		"mode":      modeToString(req.Mode),
		"selector":  buildSelector(req),
		"duration":  fmt.Sprintf("%ds", req.DurationSeconds),
		"direction": dir,
	}

	if req.ModeValue != "" {
		spec["value"] = req.ModeValue
	}

	switch action {
	case "delay":
		spec["delay"] = map[string]interface{}{
			"latency":     fmt.Sprintf("%dms", req.NetworkDelay),
			"jitter":      fmt.Sprintf("%dms", req.NetworkJitter),
			"correlation": "50",
		}
	case "loss":
		spec["loss"] = map[string]interface{}{
			"loss":        fmt.Sprintf("%.2f", req.NetworkLoss),
			"correlation": "50",
		}
	case "partition":
		spec["direction"] = "both"
	}

	crName := fmt.Sprintf("cr-%s", req.ExperimentID[:8])

	return &unstructured.Unstructured{
		Object: map[string]interface{}{
			"apiVersion": APIVersion,
			"kind":       "NetworkChaos",
			"metadata": map[string]interface{}{
				"name":      crName,
				"namespace": req.TargetNamespace,
				"labels":    buildLabels(req),
			},
			"spec": spec,
		},
	}, nil
}
