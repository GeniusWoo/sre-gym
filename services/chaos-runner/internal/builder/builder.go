package builder

import (
	"fmt"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

const (
	APIVersion = "chaos-mesh.org/v1alpha1"
)

type FaultRequest struct {
	ExperimentID    string
	DrillID         string
	TargetNamespace string
	FaultType       string
	Mode            string
	ModeValue       string
	DurationSeconds int32
	LabelSelectors  map[string]string
	Pods            []string

	NetworkDelay   int32
	NetworkJitter  int32
	NetworkLoss    float64
	NetworkPorts   []int32
	NetworkDir     string

	PodContainer string

	CPUWorkers int32
	CPULoad    int32
	MemorySize string
}

type FaultBuilder interface {
	Build(req *FaultRequest) (*unstructured.Unstructured, error)
	CRKind() string
}

func NewFaultBuilder(faultType string) (FaultBuilder, error) {
	switch faultType {
	case "NETWORK_DELAY", "NETWORK_LOSS", "NETWORK_PARTITION":
		return &NetworkChaosBuilder{}, nil
	case "POD_FAILURE", "POD_KILL", "CONTAINER_KILL":
		return &PodChaosBuilder{}, nil
	case "STRESS_CPU", "STRESS_MEMORY":
		return &StressChaosBuilder{}, nil
	default:
		return nil, fmt.Errorf("unsupported fault type: %s", faultType)
	}
}

func modeToString(mode string) string {
	switch mode {
	case "MODE_ONE", "one":
		return "one"
	case "MODE_ALL", "all":
		return "all"
	case "MODE_FIXED", "fixed":
		return "fixed"
	case "MODE_FIXED_PERCENT", "fixed-percent":
		return "fixed-percent"
	default:
		return "one"
	}
}

func buildSelector(req *FaultRequest) map[string]interface{} {
	selector := map[string]interface{}{
		"namespaces": []interface{}{req.TargetNamespace},
	}
	if len(req.LabelSelectors) > 0 {
		ls := make(map[string]interface{})
		for k, v := range req.LabelSelectors {
			ls[k] = v
		}
		selector["labelSelectors"] = ls
	}
	if len(req.Pods) > 0 {
		pods := make([]interface{}, len(req.Pods))
		for i, p := range req.Pods {
			pods[i] = p
		}
		selector["pods"] = map[string]interface{}{
			req.TargetNamespace: pods,
		}
	}
	return selector
}

func buildLabels(req *FaultRequest) map[string]interface{} {
	return map[string]interface{}{
		"sre-gym/managed-by":    "chaos-runner",
		"sre-gym/drill-id":      req.DrillID,
		"sre-gym/experiment-id": req.ExperimentID,
	}
}
