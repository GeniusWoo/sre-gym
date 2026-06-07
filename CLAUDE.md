# SRE Gym (SRE 健身房)

AI-driven SRE drill platform. Monorepo with 9 microservices: 6 in Go, 3 in Python.

## Architecture

- **Go services** (gRPC, in `services/`): chaos-runner, load-runner, drill-orchestrator, env-manager, provisioner, collector
- **Python services** (gRPC/FastAPI, in `services/`): agent-gateway, analyzer, java-analyzer
- **Shared Go code**: `pkg/` (events, auditlog, observability)
- **Proto definitions**: `proto/` (contract-first, all services)
- **Go workspace**: `go.work` links all Go modules

## Build & Test

```bash
# Build specific Go service
cd services/chaos-runner && go build ./...

# Run tests
cd services/chaos-runner && go test ./... -v

# Proto generation
make proto-gen
```

## Key Conventions

- `drill_id` format: `drill-{service}-{yyyyMMddHHmmss}-{rand6}` — flows through all services
- Namespaces: `sre-gym-system` (platform), `drill-*` (sandboxes), `chaos-mesh`, `sre-gym-engine`
- Labels: `managed-by: sre-gym`, `sre-gym/drill-id`, `sre-gym/managed-by`
- Error codes: OK=0, GUARDRAIL_REJECTED=422, ABORTED=600
- Events: CloudEvents 1.0 JSON on Kafka topics `sre-gym.{domain}`

## chaos-runner (first implemented service)

Fault injection via Chaos Mesh CRDs. 8 fault atoms: network delay/loss/partition, pod failure/kill/container-kill, CPU/memory stress.

Safety guardrails (6 rules):
1. Namespace must have `drill-` prefix
2. Namespace must exist with `managed-by: sre-gym` label
3. `drill_id` must match namespace label
4. Concurrent fault count limit (default 5)
5. `mode=all` with too many pods → downgrade to fixed-percent
6. Max duration cap (default 300s)

## Local Development (WSL2)

**Prerequisites:** WSL2 Ubuntu 24.04 with systemd enabled.

```bash
# All root operations in WSL use: wsl -u root bash -c '...'
# GOPROXY must be set for Chinese network: export GOPROXY=https://goproxy.cn,direct

# Kind cluster
kind create cluster --name sre-gym --config scripts/kind-config.yaml
# Kubeconfig at ~/.kube/config (context: kind-sre-gym)

# Chaos Mesh
helm repo add chaos-mesh https://charts.chaos-mesh.org
helm install chaos-mesh chaos-mesh/chaos-mesh -n chaos-mesh \
  --set chaosDaemon.runtime=containerd \
  --set chaosDaemon.socketPath=/run/containerd/containerd.sock

# Docker mirrors (for pulling images inside kind nodes, pre-pull + kind load):
docker pull <image> && kind load docker-image <image> --name sre-gym

# Verify full setup
bash scripts/verify-setup.sh

# Build in WSL (cross-platform .exe won't work with k8s client)
cd services/chaos-runner && go build -buildvcs=false ./cmd/chaos-runner/
```

**Tool versions:** Go 1.23+, Docker 29+, kubectl 1.32+, kind 0.25+, Helm 3.21+, protoc 28.3

## Design Docs

All design documents are in `design/` — the cross-service contract doc (`SRE健身房_跨服务横切契约.md`) is authoritative for identifiers, events, error codes, and RBAC.
