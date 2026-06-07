# SRE Gym · AI-Driven Application Resilience Platform

> **[中文文档](README.zh-CN.md)** | English

**SRE Gym** is a Kubernetes-native platform that uses LLM agents to automatically run end-to-end SRE drills against your services. In an isolated namespace, it stands up the target service with all its middleware dependencies, generates JMeter load tests, injects Chaos Mesh faults, ingests observability data, and produces a code-level availability diagnosis — with a human-in-the-loop approval gate before any destructive action.

---

## Why SRE Gym

Traditional SRE drills are slow and manual:

- **Environment setup** takes 1–3 days; the drill itself only 2–4 hours
- JMeter scripts break on every API change and need hand-updating
- Fault injection rarely couples with load tests
- Reports are shallow — no code-level recommendations
- Lessons live in individual heads, not in a searchable corpus

SRE Gym turns the whole loop into an agent-driven pipeline so drills can run continuously, on every release, and the findings compound into a reusable knowledge base.

---

## Architecture

Four-layer microservice architecture (see [`ARCHITECTURE.md`](ARCHITECTURE.md) for details):

```
┌─────────────────────────────────────────────────────┐
│ ① Entry      Web Console · OpenAPI · CLI            │
├─────────────────────────────────────────────────────┤
│ ② Control plane (LLM-driven)                        │
│   drill-orchestrator · agent-gateway · env-manager │
│   analyzer (black-box) · java-analyzer (white-box)  │
├─────────────────────────────────────────────────────┤
│ ③ Data plane (executors)                            │
│   load-runner · chaos-runner · provisioner ·        │
│   collector                                         │
├─────────────────────────────────────────────────────┤
│ ④ Drill sandbox    Isolated drill-* Namespace       │
│   Application Pod + MySQL/Redis/Kafka + Chaos Mesh  │
└─────────────────────────────────────────────────────┘
```

**Design principles**
- **Control plane ≠ data plane** — orchestrators are lightweight & stateful, executors are heavy & elastic
- **All services are stateless** — state lives in PostgreSQL / event bus; horizontal scale is trivial
- **Sync via gRPC, async via Kafka** — CloudEvents 1.0 envelopes, drill_id is the global correlation key
- **Self-discipline** — the platform itself drills itself (chaos-runner drills chaos-runner)

---

## Repository Layout

```
sre-gym/
├── ARCHITECTURE.md          ← project architecture & progress
├── README.md / README.zh-CN.md
├── Makefile                 ← proto-gen / build / test / lint / docker-build
├── go.work                  ← Go workspace (pkg + 6 Go services)
│
├── design/                  ← 10 design documents (v1.0)
├── proto/                   ← 9 service protos + common + events
├── pkg/                     ← shared Go libraries
│   ├── auditlog/            ← structured audit logging
│   ├── events/              ← CloudEvent 1.0 + Kafka producer
│   └── observability/       ← /metrics + /healthz
│
├── services/
│   ├── chaos-runner/        ← ✅ first business-complete service
│   ├── load-runner/         ← 🟡 skeleton
│   ├── drill-orchestrator/  ← 🟡 skeleton
│   ├── env-manager/         ← 🟡 skeleton
│   ├── provisioner/         ← 🟡 skeleton
│   ├── collector/           ← 🟡 skeleton
│   ├── agent-gateway/       ← 🟡 skeleton (Python, FastAPI)
│   ├── analyzer/            ← 🟡 skeleton (Python)
│   └── java-analyzer/       ← 🟡 skeleton (Python)
│
├── deploy/
│   ├── base/                ← namespaces + RBAC
│   ├── crds/                ← DrillEnvironment CRD
│   └── helm/charts/         ← Helm charts (chaos-runner first)
│
├── migrations/              ← SQL migrations (chaos-runner first)
└── scripts/proto-gen.sh     ← protoc + python grpc_tools
```

> Full per-service status, gaps, and 9-doc design index: see [`ARCHITECTURE.md`](ARCHITECTURE.md).

---

## Services

| Service | Role | Lang | State |
|---------|------|------|-------|
| `drill-orchestrator` | Workflow state machine (Temporal-style), top-level control | Go | 🟡 skeleton |
| `agent-gateway` | Unified LLM entry, tool registry, FC dispatch | Python | 🟡 skeleton |
| `env-manager` | Environment lease lifecycle (3 strategies) | Go | 🟡 skeleton |
| `analyzer` | Black-box availability diagnosis | Python | 🟡 skeleton |
| `java-analyzer` | SkyWalking profiling + ASM bytecode | Python | 🟡 skeleton |
| `load-runner` | JMeter 5.6 distributed executor | Go | 🟡 skeleton |
| **`chaos-runner`** | **Chaos Mesh CR driver + guardrails** | **Go** | **✅ 95%** |
| `provisioner` | Middleware (MySQL/Redis/Kafka) provisioning | Go | 🟡 skeleton |
| `collector` | Prometheus / Jaeger / Loki ingestion | Go | 🟡 skeleton |

🟢 business-complete · 🟡 gRPC skeleton only · 🔴 not started

---

## Tech Stack

| Layer | Choice |
|-------|--------|
| Service framework | Go 1.23 (data plane) · Python 3.11+ (agent plane) |
| Module mgmt | Go workspaces + uv/pip (pyproject) |
| Sync RPC | gRPC (9 service protos defined) |
| Async events | Kafka · CloudEvents 1.0 JSON envelopes |
| RDBMS | PostgreSQL (pgxpool) |
| Cache | Redis (declared, not wired) |
| Object store | MinIO (design only) |
| Vector store | pgvector (design only) |
| Chaos tool | Chaos Mesh 2.6+ (chaos-runner integrated) |
| Load engine | JMeter 5.6 (load-runner skeleton) |
| Observability | Prometheus · Jaeger · Loki |
| Orchestrator | Kubernetes · Helm · (planned) ArgoCD |

---

## Quickstart

### Prerequisites

- Go 1.23+
- Python 3.11+ (for agent / analyzer services)
- `protoc` + `protoc-gen-go` + `protoc-gen-go-grpc`
- `grpcio-tools` (`pip install grpcio-tools`)
- Docker (for image builds)
- Access to a Kubernetes cluster (kind / minikube / real) for runtime tests

### 1. Generate proto code

```bash
make proto-gen        # outputs to ./gen/{go,python}
```

### 2. Build a service

```bash
make build-chaos-runner
ls bin/chaos-runner
```

### 3. Run unit tests

```bash
make test-chaos-runner
```

### 4. Build Docker image

```bash
make docker-build-chaos-runner
```

### 5. Lint

```bash
make lint             # requires golangci-lint installed
```

---

## chaos-runner (the first business-complete service)

`chaos-runner` is the only service with full business logic implemented. It:

- Receives fault-injection requests via gRPC (`InjectFault` / `RecoverFault` / `RecoverAll` / `GetExperimentStatus` / `ListExperiments`)
- Validates requests against **6 guardrail rules** (namespace prefix, managed-by label, drill-id match, concurrent-limit cap, mode=all downgrade, duration cap)
- Constructs **8 P0 fault types** → Chaos Mesh CRs (NetworkChaos, PodChaos, StressChaos)
- Watches CR status via dynamic informer; transitions through `Injecting → Running → Finished`
- Reaps stale experiments after `maxDuration + 60s` buffer
- Publishes `chaos.injected` / `chaos.recovered` events to Kafka topic `sre-gym.chaos`
- Emits Prometheus metrics (`sregym_chaos_inject_total`, `sregym_chaos_active_experiments`, `sregym_chaos_guardrail_reject_total`)
- Persists all experiments to PostgreSQL (`chaos_experiments` table)

```bash
# after go test
cd services/chaos-runner
go test ./... -v
# 12 builder tests + 7 guardrail tests
```

---

## Development Roadmap

The platform ships in **5 phases** derived from the design documents in `design/`:

| Phase | Weeks | Focus | Status |
|-------|-------|-------|--------|
| P0 Foundation | 1–2 | proto-gen, real Kafka producer, e2e smoke, cleanup | ⏳ next |
| P1 MVP load | 6 | load-runner business + agent-gateway minimal loop | 🔜 |
| P2 Environment automation | 8 | env-manager + provisioner + DrillEnvironment Controller | 🔜 |
| P3 Drill orchestration & linkage | 6 | drill-orchestrator state machine + agent-gateway complete | 🔜 |
| P4 Observability analysis | 6 | collector + analyzer + java-analyzer + knowledge base | 🔜 |
| P5 Entry & CD | 4 | Web Console / CLI / OpenAPI + CI/CD + full Helm | 🔜 |

Total: **~31 weeks** (≈ 7–8 months) to a full MVP.

Detailed phase breakdown and current gap analysis: see [`ARCHITECTURE.md`](ARCHITECTURE.md#10-推荐下一步按优先级).

---

## Design Documents (v1.0)

All 10 design docs live in [`design/`](design/):

1. [整体方案设计](design/SRE健身房_整体方案设计.md) — overall plan
2. [微服务架构方案](design/SRE健身房_微服务架构方案.md) — microservice architecture
3. [跨服务横切契约](design/SRE健身房_跨服务横切契约.md) — cross-service contracts (read first!)
4. [演练编排服务](design/SRE健身房_演练编排服务详细设计.md) — drill-orchestrator
5. [智能体网关服务](design/SRE健身房_智能体网关服务详细设计.md) — agent-gateway
6. [环境生命周期服务](design/SRE健身房_环境生命周期服务详细设计.md) — env-manager + provisioner
7. [压测执行服务](design/SRE健身房_压测执行服务详细设计.md) — load-runner
8. [故障注入服务](design/SRE健身房_故障注入服务详细设计.md) — chaos-runner
9. [数据采集与分析服务](design/SRE健身房_数据采集与分析服务详细设计.md) — collector + analyzer
10. [Java运行时分析服务](design/SRE健身房_Java运行时分析服务详细设计.md) — java-analyzer

> ⚠ Docs are in Chinese (the team's working language). Code identifiers, gRPC, and PR descriptions are in English.

---

## Cross-Cutting Contracts (fixed)

Per `design/SRE健身房_跨服务横切契约.md` — these are the binding rules between services:

- **drill_id format**: `drill-{service}-{yyyyMMddHHmmss}-{rand6}` — carried in gRPC metadata `x-drill-id`, event payload, K8s label `sre-gym/drill-id`, structured logs, and high-cardinality Prometheus dimensions
- **Event bus**: Kafka, topics `sre-gym.{domain}`, CloudEvents 1.0 JSON envelope, at-least-once
- **Namespaces**: `sre-gym-system` / `sre-gym-engine` (platform), `chaos-mesh` (control plane), `drill-*` (sandboxes, must carry `managed-by=sre-gym` + `sre-gym/drill-id` labels)
- **Error codes**: `proto/common/errors.proto` (OK / INVALID_ARGUMENT / UNAUTHORIZED_TOOL / NOT_FOUND / GUARDRAIL_REJECTED / QUOTA_EXCEEDED / INTERNAL / DOWNSTREAM_TIMEOUT / ABORTED / MAX_ITERATIONS)
- **RBAC**: each service has its own ServiceAccount, minimum-privilege ClusterRoles

Any change to a cross-cutting rule requires a review across all service owners.

---

## Contributing

The team is currently in the early-build phase. Contributions are welcome for:

1. **proto code generation** — `make proto-gen` is the first blocker
2. **service scaffolding** — the 8 skeleton services need business logic
3. **Kubernetes manifests** — most services lack RBAC / Helm / Dockerfile
4. **e2e tests** — chaos-runner is the first to have a kind test target

Please open an issue before submitting a PR that touches a contract (proto / event / error code / identifier format).

---

## License

TBD

---

## Maintainers

SRE Platform Engineering team
