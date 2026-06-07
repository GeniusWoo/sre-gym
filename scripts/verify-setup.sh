#!/bin/bash
# SRE Gym - Local Development Environment Verification Script
# Run this in WSL to validate the complete setup

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

PASS=0
FAIL=0
WARN=0

check() {
    local desc="$1"
    shift
    if eval "$@" > /dev/null 2>&1; then
        echo -e "${GREEN}[PASS]${NC} $desc"
        ((PASS++))
    else
        echo -e "${RED}[FAIL]${NC} $desc"
        ((FAIL++))
    fi
}

warn_check() {
    local desc="$1"
    shift
    if eval "$@" > /dev/null 2>&1; then
        echo -e "${GREEN}[PASS]${NC} $desc"
        ((PASS++))
    else
        echo -e "${YELLOW}[WARN]${NC} $desc"
        ((WARN++))
    fi
}

echo "============================================"
echo "  SRE Gym Local Environment Verification"
echo "============================================"
echo ""

# 1. Tool chain
echo "--- Tool Chain ---"
check "Go installed"          "go version"
check "Docker running"        "docker info"
check "kubectl installed"     "kubectl version --client"
check "kind installed"        "kind --version"
check "helm installed"        "helm version"
check "protoc installed"      "protoc --version"
check "protoc-gen-go"         "which protoc-gen-go"
check "protoc-gen-go-grpc"    "which protoc-gen-go-grpc"
echo ""

# 2. Kind cluster
echo "--- Kind Cluster ---"
check "kind cluster exists"   "kind get clusters | grep sre-gym"
check "kubectl can reach API" "kubectl --context kind-sre-gym get nodes"
check "3 nodes present"       "[ \$(kubectl --context kind-sre-gym get nodes --no-headers | wc -l) -eq 3 ]"
check "All nodes Ready"       "[ \$(kubectl --context kind-sre-gym get nodes --no-headers | grep -c ' Ready') -eq 3 ]"
echo ""

# 3. Namespaces
echo "--- Namespaces ---"
check "sre-gym-system ns"     "kubectl --context kind-sre-gym get ns sre-gym-system"
check "sre-gym-engine ns"     "kubectl --context kind-sre-gym get ns sre-gym-engine"
check "chaos-mesh ns"         "kubectl --context kind-sre-gym get ns chaos-mesh"
echo ""

# 4. Chaos Mesh
echo "--- Chaos Mesh ---"
warn_check "Chaos Mesh CRDs installed"    "kubectl --context kind-sre-gym get crd networkchaos.chaos-mesh.org"
warn_check "chaos-controller-manager"      "kubectl --context kind-sre-gym get pods -n chaos-mesh -l app.kubernetes.io/component=controller-manager --no-headers | grep Running"
warn_check "chaos-daemon running"          "kubectl --context kind-sre-gym get pods -n chaos-mesh -l app.kubernetes.io/component=chaos-daemon --no-headers | grep Running"
echo ""

# 5. PostgreSQL
echo "--- PostgreSQL ---"
warn_check "postgres pod running"          "kubectl --context kind-sre-gym get pods -n sre-gym-system -l app=postgres --no-headers | grep Running"
warn_check "postgres service exists"       "kubectl --context kind-sre-gym get svc postgres -n sre-gym-system"
echo ""

# 6. RBAC
echo "--- RBAC ---"
check "chaos-runner SA"       "kubectl --context kind-sre-gym get sa chaos-runner -n sre-gym-system"
check "chaos-runner ClusterRole" "kubectl --context kind-sre-gym get clusterrole chaos-runner-role"
echo ""

# 7. Go builds
echo "--- Go Builds (Linux) ---"
BASEDIR=/mnt/c/Users/13411/Documents/MyCode/sre-gym
export GOPROXY=https://goproxy.cn,direct
for svc in chaos-runner load-runner drill-orchestrator env-manager provisioner collector; do
    check "build $svc" "cd $BASEDIR/services/$svc && go build -buildvcs=false -o /dev/null ./cmd/$svc/"
done
echo ""

# 8. Tests
echo "--- Unit Tests ---"
check "guardrail tests"  "cd $BASEDIR/services/chaos-runner && go test -buildvcs=false ./internal/guardrail/ -count=1"
check "builder tests"    "cd $BASEDIR/services/chaos-runner && go test -buildvcs=false ./internal/builder/ -count=1"
echo ""

# 9. Proto generation
echo "--- Proto Generated Code ---"
check "common/*.pb.go"          "ls $BASEDIR/common/*.pb.go"
check "chaos_runner/v1/*.pb.go" "ls $BASEDIR/chaos_runner/v1/*.pb.go"
check "events/*.pb.go"          "ls $BASEDIR/events/*.pb.go"
echo ""

# Summary
echo "============================================"
echo -e "  Results: ${GREEN}$PASS passed${NC}, ${RED}$FAIL failed${NC}, ${YELLOW}$WARN warnings${NC}"
echo "============================================"

if [ $FAIL -gt 0 ]; then
    exit 1
fi
