# SRE 健身房 · 项目架构与开发进度

> 整理时间：2026-06-07
> 仓库根：`C:\Users\13411\Documents\MyCode\sre-gym`
> 当前分支：`main`（仅一次 `Initial commit` 9de323f）

---

## 1. 项目一句话

**SRE 健身房** 是一个由 LLM Agent 驱动的「应用演练平台」：在隔离 Namespace 里自动搭好目标服务的全套依赖，注入 JMeter 压测与 Chaos Mesh 故障，实时采集可观测数据，调用 LLM 分析并生成可用性诊断报告。当前处于"九大服务骨架已就位、chaos-runner 单点先落地"的阶段。

---

## 2. 整体架构（来自设计文档）

四层结构：

```
┌─────────────────────────────────────────────────────┐
│ ① 用户入口层    Web 控制台 / OpenAPI / CLI          │
├─────────────────────────────────────────────────────┤
│ ② Agent 智能调度层（LLM 驱动）                       │
│   drill-orchestrator · agent-gateway · env-manager │
│   analyzer（黑盒分析）+ java-analyzer（白盒分析）    │
├─────────────────────────────────────────────────────┤
│ ③ 演练执行层（数据面）                               │
│   load-runner · chaos-runner · provisioner ·        │
│   collector                                         │
├─────────────────────────────────────────────────────┤
│ ④ 演练沙箱层    独立 drill-* Namespace,             │
│   NetworkPolicy 隔离, JMeter / Chaos Mesh /         │
│   MySQL+Redis+Kafka 等中间件                         │
└─────────────────────────────────────────────────────┘
```

设计原则：
- **控制面（编排层）/ 数据面（执行层）分离**
- **同步 gRPC，异步 Kafka 事件总线**
- **演练沙箱与平台服务用不同 PriorityClass 隔离**
- **平台自身进健身房演练**（自举原则）

完整设计与契约详见 `design/` 目录（10 份 markdown）。

---

## 3. 微服务清单与状态

| # | 服务 | 角色 | 语言 | 状态 | 备注 |
|---|------|------|------|------|------|
| 1 | `drill-orchestrator` | 编排（控制面） | Go | 🟡 骨架 | 仅 gRPC + health + reflection |
| 2 | `agent-gateway` | LLM Agent 网关 | Python | 🟡 骨架 | FastAPI + `/healthz`；pyproject 已声明 grpcio/fastapi/pydantic/redis |
| 3 | `env-manager` | 环境租约 | Go | 🟡 骨架 | 仅 gRPC + health + reflection |
| 4 | `analyzer` | 黑盒分析 | Python | 🟡 骨架 | logging only；TODO 起 gRPC |
| 5 | `java-analyzer` | JVM 运行时/字节码分析 | Python | 🟡 骨架 | logging only |
| 6 | `load-runner` | JMeter 压测 | Go | 🟡 骨架 | 仅 gRPC + health + reflection |
| 7 | `chaos-runner` | 故障注入 | Go | 🟢 **首个实现完成** | 详见 §5 |
| 8 | `provisioner` | 中间件供给 | Go | 🟡 骨架 | 仅 gRPC + health + reflection |
| 9 | `collector` | 遥测采集 | Go | 🟡 骨架 | 仅 gRPC + health + reflection |

图例：🟢 有业务实现 · 🟡 仅有 gRPC/入口骨架 · 🔴 未建

---

## 4. 仓库结构

```
sre-gym/
├── README.md                  ← 几乎为空（"# sre-gym"）
├── Makefile                   ← proto-gen / build / test / lint / docker-build
├── go.work                    ← 多模块工作区（pkg + 6 个 Go 服务）
├── go.work.sum                ← 依赖锁文件（已生成，说明 chaos-runner 至少 build 过）
│
├── design/                    ← 10 份完整设计文档
│   ├── SRE健身房_整体方案设计.md            （v1.0 草稿，1567 行总方案）
│   ├── SRE健身房_微服务架构方案.md
│   ├── SRE健身房_跨服务横切契约.md          （标识符/事件/RBAC/错误码/启动顺序）
│   ├── SRE健身房_演练编排服务详细设计.md
│   ├── SRE健身房_智能体网关服务详细设计.md
│   ├── SRE健身房_环境生命周期服务详细设计.md
│   ├── SRE健身房_压测执行服务详细设计.md
│   ├── SRE健身房_故障注入服务详细设计.md
│   ├── SRE健身房_数据采集与分析服务详细设计.md
│   └── SRE健身房_Java运行时分析服务详细设计.md
│
├── proto/                     ← 9 服务 + common + events
│   ├── common/{context,errors,selector}.proto
│   ├── events/{drill,load,chaos}_events.proto
│   ├── agent_gateway/v1/agent_gateway.proto
│   ├── analyzer/v1/analyzer.proto
│   ├── chaos_runner/v1/chaos_runner.proto
│   ├── collector/v1/collector.proto
│   ├── env_manager/v1/env_manager.proto
│   ├── java_analyzer/v1/java_analyzer.proto
│   ├── load_runner/v1/load_runner.proto
│   ├── orchestrator/v1/orchestrator.proto
│   └── provisioner/v1/provisioner.proto
│
├── pkg/                       ← 跨服务共享 Go 库（module: github.com/sre-gym/pkg）
│   ├── auditlog/audit.go      ← 结构化审计日志（JSON via slog）
│   ├── events/{kafka,producer}.go  ← CloudEvents 1.0 信封 + Kafka Producer（生产侧为 stub）
│   └── observability/metrics.go    ← Prometheus /metrics + /healthz HTTP 服务
│
├── services/
│   ├── chaos-runner/          ← 🟢 已实现（见 §5）
│   ├── load-runner/           ← 🟡 骨架
│   ├── drill-orchestrator/    ← 🟡 骨架
│   ├── env-manager/           ← 🟡 骨架
│   ├── provisioner/           ← 🟡 骨架
│   ├── collector/             ← 🟡 骨架
│   ├── agent-gateway/         ← 🟡 骨架（Python）
│   ├── analyzer/              ← 🟡 骨架（Python）
│   └── java-analyzer/         ← 🟡 骨架（Python）
│
├── deploy/                    ← 平台部署清单
│   ├── base/
│   │   ├── namespaces.yaml        ← sre-gym-system + sre-gym-engine
│   │   └── rbac/chaos-runner.yaml ← SA + ClusterRole + ClusterRoleBinding
│   ├── crds/
│   │   └── drill-environment.yaml ← DrillEnvironment CRD（lifecycle 三态）
│   └── helm/
│       └── charts/chaos-runner/   ← 唯一的 Helm chart（Chart.yaml + deployment/service/rbac/values）
│
├── migrations/
│   └── chaos-runner/001_initial.sql   ← chaos_experiments 表（其他服务无）
│
└── scripts/
    └── proto-gen.sh           ← protoc + python grpc_tools 调用脚本（输出到 ./gen/）
```

> **遗留噪音**：根目录还有一批空目录疑似误生成（疑似脚手架把 Go 模板 `{{- $svc }}` 字面化所致），
> 包括 `protoagent_gatewayv1/`、`protoanalyzerv1/`、`protochaos_runnerv1/`、`protocommon/`、
> `protoenv_managerv1/`、`protoevents/`、`protojava_analyzerv1/`、`protoload_runnerv1/`、
> `protoorchestratorv1/`、`protoprovisionerv1/`、`protocollectorv1/`、`pkgauditlog/`、
> `pkgevents/`、`pkgobservability/`、`migrationschaos-runner/`、`deploybaserbac/`、
> `deploycrds/`、`deployhelmchartschaos-runnertemplates/`、`services$svc/`。
> 这些都是**空目录**，建议清理。`services/chaos-runner/internal/$svc` 等模板
> 残留命名也未发现。

---

## 5. 重点：chaos-runner 实现现状

`chaos-runner` 是**唯一完成业务实现的服务**，落地了完整的设计闭环。

### 5.1 模块划分

| 子包 | 文件 | 职责 |
|------|------|------|
| `cmd/chaos-runner/main.go` | — | 进程入口、装配 DI、启 gRPC `:9090` + metrics `:9091` + signal/shutdown |
| `internal/config` | `config.go` | env-based config（GRPC/METRICS/DB_DSN/KAFKA_BROKERS + 6 项护栏阈值） |
| `internal/guardrail` | `guardrail.go` + `guardrail_test.go` | 6 条护栏规则 |
| `internal/builder` | `builder.go` + `network.go` + `pod.go` + `stress.go` + `builder_test.go` | 3 类 Chaos Mesh CR 构造器 |
| `internal/repo` | `repo.go` | PostgreSQL (pgxpool) 仓储：CRUD + ListByDrill + CountActive + FindRunningOlderThan + FindActiveByDrill |
| `internal/manager` | `manager.go` | K8s dynamic client 包装：ApplyCR / DeleteCR / DeleteByDrillID + ChaosMesh CR Informer 状态同步 + 1 分钟兜底 Reaper |
| `internal/server` | `server.go` | 业务 gRPC 方法（占位 `RegisterChaosRunnerServiceServer`）+ Prometheus 指标 + 审计 + 事件发布 |
| `internal/audit` | `audit.go` | 薄封装 `pkg/auditlog` |

### 5.2 已实现能力

- ✅ 6 条护栏规则（namespace 前缀、managed-by 标签、drill-id 匹配、并发上限、mode=all 自动降级为 fixed-percent、duration 上限）
- ✅ 3 种 Chaos Mesh CR 构造器（NetworkChaos / PodChaos / StressChaos），覆盖 8 种故障
- ✅ 注入 → 状态机 `Injecting → Running → Finished/Failed`（通过 dynamic informer 监听 `status.conditions`）
- ✅ 超时兜底 Reaper（`maxDuration + 60s` 缓冲）
- ✅ Prometheus 指标：`sregym_chaos_inject_total{fault_type,result}`、`sregym_chaos_active_experiments{namespace}`、`sregym_chaos_guardrail_reject_total{rule}`
- ✅ CloudEvents 1.0 事件发布到 `sre-gym.chaos` topic（`chaos.injected` / `chaos.recovered`）
- ✅ 审计日志（drill_id、action、actor、target、result、reason）
- ✅ PostgreSQL 持久化（schema 见 `migrations/chaos-runner/001_initial.sql`）
- ✅ Helm chart + RBAC + Deployment + Service
- ✅ 单元测试：builder 12 个用例、guardrail 7 个用例

### 5.3 已知缺口（chaos-runner 内）

1. **`server.go` 末尾的 `RegisterChaosRunnerServiceServer` 是占位空函数**，未通过 `protoc-gen-go-grpc` 真正生成。说明：
   - `protoc-gen-go` / `protoc-gen-go-grpc` 还未在 `go.work.sum` 里跑出生成代码
   - `proto/chaos_runner/v1/chaos_runner.proto` 里的 `FaultType` enum 字段值（`NETWORK_DELAY` 等字符串）和 `server.go` 内部用的字符串一致，是手工对齐的，**待 proto 真正生成时再切到 `sregym.chaos.v1.FaultType` 枚举**
2. **`pkg/events/kafka.go` 的 `Publish` 是 no-op**（仅 slog），尚未接 `segmentio/kafka-go` 或 `confluent-kafka-go`
3. **`server.go` 里 `RegisterGRPC` 注册的 `s` 形参**和 protobuf 生成的注册函数签名**不会直接匹配**，需要生成后调整
4. **informer 监听了三种 CR，但 server 的 gRPC `InjectFault` 已经能下发这三种**，闭环但未 e2e 验证

---

## 6. 跨服务契约（已定版）

详见 `design/SRE健身房_跨服务横切契约.md`。摘要：

### 6.1 标识符规范

| 标识符 | 格式 | 生成方 |
|--------|------|--------|
| `drill_id` | `drill-{service}-{yyyyMMddHHmmss}-{rand6}` | drill-orchestrator |
| `drill_namespace` | `drill-{service}-{rand}` | env-manager |
| `experiment_id` / `load_test_id` / `agent_session_id` | UUID v4 | 各服务 |
| `env_id` | DrillEnvironment CRD name | env-manager |
| `scene_id` | `scene-{purpose}-{seq}` | orchestrator/Agent |

`drill_id` 必带：gRPC context header `x-drill-id`、事件 payload 顶层、K8s label `sre-gym/drill-id`、结构化日志字段、Prometheus 高基数维度。

### 6.2 事件总线

- 选型 Kafka，部署在 `sre-gym-system`，topic 命名 `sre-gym.{domain}`
- 消息格式 CloudEvents 1.0 JSON 信封（`drill_id` 提到顶层）
- 投递至少一次，消费者需幂等

### 6.3 错误码（已定 `proto/common/errors.proto`）

`OK / INVALID_ARGUMENT(400) / UNAUTHORIZED_TOOL(403) / NOT_FOUND(404) / GUARDRAIL_REJECTED(422) / QUOTA_EXCEEDED(429) / INTERNAL(500) / DOWNSTREAM_TIMEOUT(504) / ABORTED(600) / MAX_ITERATIONS(601)`

### 6.4 Namespace 约定

- `sre-gym-system` / `sre-gym-engine` 平台
- `chaos-mesh` Chaos Mesh 控制面
- `drill-*` 演练沙箱（必带 `managed-by=sre-gym` + `sre-gym/drill-id` 标签，chaos-runner 护栏已校验）

---

## 7. 技术栈

| 维度 | 选型 |
|------|------|
| 服务框架 | Go 1.23（执行层）/ Python 3.11+（Agent 层） |
| 模块管理 | Go workspaces (`go.work`) + uv/pip（Python pyproject） |
| 同步通信 | gRPC（9 个服务 proto 已定义，未生成代码） |
| 异步通信 | Kafka（CloudEvents 1.0） |
| 关系库 | PostgreSQL（pgxpool） |
| 缓存 | Redis（pyproject 声明但未使用） |
| 对象存储 | MinIO（设计文档提及，仓库未落地） |
| 向量库 | pgvector（设计文档提及，未落地） |
| Chaos 工具 | Chaos Mesh 2.6+（chaos-runner 已对接 NetworkChaos/PodChaos/StressChaos） |
| 压测引擎 | JMeter 5.6（load-runner 骨架） |
| 可观测性 | Prometheus client + Jaeger + Loki（设计阶段） |
| 容器编排 | Kubernetes（K8s client-go 已用于 chaos-runner） |
| 部署 | Helm + ArgoCD（仅 chaos-runner 有 chart） |
| 镜像构建 | 仅有 chaos-runner 的 Dockerfile（`golang:1.23-alpine` → `alpine:3.20`） |

---

## 8. 里程碑规划（来自设计文档）

| 阶段 | 周数 | 主题 | 关键交付 | 当前完成度 |
|------|------|------|----------|-----------|
| 1 | 6 周 | MVP：JMeter Agent 化 | 压测配置 Agent、JMX 自动生成、JMeter 引擎自动启动、基础报告 | 0%（load-runner 仅有骨架） |
| 2 | 8 周 | 演练环境自动化 | Operator 拉中间件、`DrillEnvironment` CRD、租约三种策略、镜像重写 | 10%（CRD 已定义，env-manager 骨架） |
| 3 | 6 周 | 可观测性分析 | 分析 Agent、可用性规则库、知识库 | 0%（analyzer 骨架） |
| 4 | 8 周 | 故障注入 Agent + 联动 | 故障注入 Agent、Chaos Mesh 接入、20+ 场景库、人工审批 | **80%+**（chaos-runner 全栈实现，agent 编排未起） |

> chaos-runner 的实现度领先于"第四阶段"的技术设计，但其他环节（演练编排、Agent 网关、Chaos 场景库）尚未动工。

---

## 9. 已识别的问题 / 建议清理项

1. **空目录噪音**：见 §4 末尾列表，全是空目录，疑似模板解析 bug 残留，建议 `rm -rf` 清理
2. **proto 未生成**：`proto-gen.sh` 已写但仓库无 `gen/` 产物；`chaos-runner/server.go` 的 `RegisterChaosRunnerServiceServer` 是占位
3. **服务间集成未联调**：9 个服务各自 gRPC 端口 `:9090`、k8s namespace 各自独立，没有任何服务发现/Service 文件（除 chaos-runner）
4. **Python 服务没有 Dockerfile**：`agent-gateway` / `analyzer` / `java-analyzer` 缺镜像
5. **Helm chart 只有 chaos-runner 一个**：其他 5 个 Go 服务 + 3 个 Python 服务均无 chart
6. **数据库 schema 缺**：除 `chaos_experiments` 外，`drills / drill_environments / load_tests / reports / users` 等核心表无 migration
7. **Kafka Producer 是 stub**：`pkg/events/kafka.go` 实际未发送
8. **没有 CI 配置**：无 `.github/workflows`、无 `.golangci.yml`（虽然 Makefile 有 `lint` target）
9. **没有 README**：根 README 仅 "# sre-gym" 一行
10. **没有 `kustomization.yaml` / `argocd` 配置**：GitOps 链路未建

---

## 10. 推荐下一步（按优先级）

| P | 动作 | 理由 |
|---|------|------|
| P0 | 跑 `make proto-gen`，生成 Go/Python gRPC 代码，补 `chaos-runner` 的 `RegisterChaosRunnerServiceServer` | 唯一阻塞端到端验证 |
| P0 | 接 `segmentio/kafka-go` 到 `pkg/events/kafka.go` | 事件流不闭环，analyzer 无法订阅 |
| P0 | 给 chaos-runner 写至少一个 e2e 集成测试（起 minikube + chaos-mesh，注入一次网络延迟） | 验证全链路 |
| P1 | 清理 §4 的空目录残留 | 仓库整洁 |
| P1 | 为 `drill_orchestrator` 起一个最小可跑工作流（虽然设计是 LangGraph/Temporal，但 Go 版可先用内存状态机起 MVP） | 编排层是 9 服务的中枢 |
| P1 | 补 DrillEnvironment 的租约 Controller（CRD 已定义，无 controller） | env-manager 与 provisioner 的桥梁 |
| P1 | 补 5 个 Go 服务 + 3 个 Python 服务的 Dockerfile + Helm chart | 可部署化 |
| P2 | 起 CI（GitHub Actions：proto check / go test / ruff / docker build） | 防止回归 |
| P2 | 补数据库 schema migration：drills / drill_environments / load_tests / reports | 持久化主线数据 |
| P2 | 写 OpenAPI/CLI/Console 任一作为入口 | 验收 UI |

---

## 11. 附录 A：服务依赖图（设计意图，当前未连线）

```
                    ┌──────────────────────┐
                    │   drill-orchestrator │  控制中枢
                    └──────┬───────────────┘
            ┌──────────────┼──────────────┬──────────────┐
            ▼              ▼              ▼              ▼
       env-manager   load-runner   chaos-runner   analyzer
            │              │              │              │
            ▼              ▼              ▼              ▼
       provisioner    (JMeter)      (Chaos Mesh)   java-analyzer
                                          │
                                          ▼
                                     collector
                                          ▲
                                          │
                                  agent-gateway（被所有数据面服务调）
```

## 12. 附录 B：已落地 vs 设计意图对照

| 项 | 设计 | 当前 |
|----|------|------|
| 9 服务 proto 定义 | ✅ | ✅（11 个 .proto，含 common/events） |
| proto 生成代码 | — | ❌（未生成） |
| chaos-runner 业务 | ✅ | ✅（单点完成度最高） |
| 其他 8 服务业务 | ✅ | ❌（仅 gRPC skeleton + health） |
| `pkg/auditlog` | — | ✅ |
| `pkg/events` CloudEvent 信封 | ✅ | ✅ |
| `pkg/events` Kafka Producer | ✅ | 🟡（slog stub） |
| `pkg/observability` | — | ✅（/metrics + /healthz） |
| `deploy/base` Namespace + RBAC | ✅ | ✅（chaos-runner） |
| `deploy/crds` DrillEnvironment | ✅ | ✅（schema 完整） |
| Helm chart | ✅ | 🟡（仅 chaos-runner） |
| Chaos Mesh 集成 | ✅ | ✅（3 种 CR，状态同步） |
| 护栏 6 规则 | ✅ | ✅ |
| 审计日志 | ✅ | ✅ |
| 事件发布 | ✅ | 🟡（构造完成，未真发） |
| Prometheus 指标 | ✅ | ✅（仅 chaos-runner） |
| e2e 测试 | ✅ | ❌ |
| 演练知识库 / 向量库 | ✅ | ❌ |
| LLM Agent 实际实现 | ✅ | ❌ |
| Web 控制台 / CLI | ✅ | ❌ |
| GitOps / CI | ✅ | ❌ |

---

*文档结束 · 由仓库扫描 + 设计文档交叉整理生成*
