# SRE 健身房 · AI 驱动的应用韧性演练平台

> English: [README.md](README.md) | **中文**

**SRE 健身房**（SRE Gym）是一个 Kubernetes 原生、由 LLM Agent 驱动的应用演练平台。它能在隔离的 Namespace 中自动拉起目标服务及其全部中间件依赖，生成 JMeter 压测脚本，注入 Chaos Mesh 故障，采集可观测数据，并产出**定位到代码行的可用性诊断报告**——所有破坏性操作前都设有人工审批节点。

---

## 为什么需要 SRE 健身房

传统 SRE 演练慢且重人：

- **环境搭建** 耗时 1\~3 天，演练本身只需 2\~4 小时
- JMeter 脚本随 API 变更频繁失效，需人工维护
- 故障注入与压测常常脱节
- 报告浅，缺乏代码级建议
- 经验散落在个人脑中，无法沉淀复用

SRE 健身房把整套流程 Agent 化，让演练可以**每次发布都跑**，让发现的问题**持续累积为知识库**。

---

## 整体架构

四层微服务架构（详见 [`ARCHITECTURE.md`](ARCHITECTURE.md)）：

```
┌─────────────────────────────────────────────────────┐
│ ① 入口层    Web Console · OpenAPI · CLI             │
├─────────────────────────────────────────────────────┤
│ ② 编排层（控制面，LLM 驱动）                          │
│   drill-orchestrator · agent-gateway · env-manager │
│   analyzer（黑盒分析）· java-analyzer（白盒分析）   │
├─────────────────────────────────────────────────────┤
│ ③ 执行层（数据面）                                   │
│   load-runner · chaos-runner · provisioner ·        │
│   collector                                         │
├─────────────────────────────────────────────────────┤
│ ④ 演练沙箱层    独立 drill-* Namespace              │
│   应用 Pod + MySQL/Redis/Kafka + Chaos Mesh         │
└─────────────────────────────────────────────────────┘
```

**设计原则**

- **控制面 ≠ 数据面**：编排层轻量有状态，执行层重负载可弹性
- **所有服务无状态**：状态全部外置到 PostgreSQL / 事件总线，可任意水平扩展
- **同步 gRPC，异步 Kafka**：CloudEvents 1.0 信封，drill_id 是全局关联键
- **自举原则**：平台自身也要进健身房演练（chaos-runner 演练 chaos-runner）

---

## 仓库结构

```
sre-gym/
├── ARCHITECTURE.md          ← 项目架构与开发进度（先读）
├── README.md / README.zh-CN.md
├── Makefile                 ← proto-gen / build / test / lint / docker-build
├── go.work                  ← Go 多模块工作区（pkg + 6 个 Go 服务）
│
├── design/                  ← 10 份 v1.0 设计文档
├── proto/                   ← 9 服务 proto + common + events
├── pkg/                     ← 共享 Go 库
│   ├── auditlog/            ← 结构化审计日志
│   ├── events/              ← CloudEvent 1.0 + Kafka 生产者
│   └── observability/       ← /metrics + /healthz
│
├── services/
│   ├── chaos-runner/        ← ✅ 首个业务完整实现
│   ├── load-runner/         ← 🟡 骨架
│   ├── drill-orchestrator/  ← 🟡 骨架
│   ├── env-manager/         ← 🟡 骨架
│   ├── provisioner/         ← 🟡 骨架
│   ├── collector/           ← 🟡 骨架
│   ├── agent-gateway/       ← 🟡 骨架（Python · FastAPI）
│   ├── analyzer/            ← 🟡 骨架（Python）
│   └── java-analyzer/       ← 🟡 骨架（Python）
│
├── deploy/
│   ├── base/                ← namespace + RBAC
│   ├── crds/                ← DrillEnvironment CRD
│   └── helm/charts/         ← Helm chart（chaos-runner 已落地）
│
├── migrations/              ← SQL 迁移（chaos-runner 已落地）
└── scripts/proto-gen.sh     ← protoc + python grpc_tools 调用脚本
```

> 各服务状态、缺口、9 份设计索引：见 [`ARCHITECTURE.md`](ARCHITECTURE.md)。

---

## 服务清单

| 服务 | 角色 | 语言 | 状态 |
|------|------|------|------|
| `drill-orchestrator` | 顶层工作流状态机（Temporal 风格） | Go | 🟡 骨架 |
| `agent-gateway` | LLM 统一入口 + 工具注册 + FC 分发 | Python | 🟡 骨架 |
| `env-manager` | 环境租约生命周期（三种策略） | Go | 🟡 骨架 |
| `analyzer` | 黑盒可用性诊断 | Python | 🟡 骨架 |
| `java-analyzer` | SkyWalking 剖析 + ASM 字节码分析 | Python | 🟡 骨架 |
| `load-runner` | JMeter 5.6 分布式执行 | Go | 🟡 骨架 |
| **`chaos-runner`** | **Chaos Mesh CR 驱动 + 护栏** | **Go** | **✅ 95%** |
| `provisioner` | 中间件（MySQL/Redis/Kafka）供给 | Go | 🟡 骨架 |
| `collector` | Prometheus / Jaeger / Loki 数据采集 | Go | 🟡 骨架 |

图例：🟢 业务实现完整 · 🟡 仅 gRPC 骨架 · 🔴 未启动

---

## 技术栈

| 维度 | 选型 |
|------|------|
| 服务框架 | Go 1.23（执行层）· Python 3.11+（Agent 层） |
| 模块管理 | Go workspaces + uv/pip（pyproject） |
| 同步通信 | gRPC（9 服务 proto 已定） |
| 异步通信 | Kafka · CloudEvents 1.0 JSON 信封 |
| 关系库 | PostgreSQL（pgxpool） |
| 缓存 | Redis（pyproject 声明，未接入） |
| 对象存储 | MinIO（设计阶段） |
| 向量库 | pgvector（设计阶段） |
| Chaos 工具 | Chaos Mesh 2.6+（chaos-runner 已对接） |
| 压测引擎 | JMeter 5.6（load-runner 骨架） |
| 可观测 | Prometheus · Jaeger · Loki |
| 编排 | Kubernetes · Helm ·（规划中）ArgoCD |

---

## 快速开始

### 环境要求

- Go 1.23+
- Python 3.11+（Agent / Analyzer 服务）
- `protoc` + `protoc-gen-go` + `protoc-gen-go-grpc`
- `grpcio-tools`（`pip install grpcio-tools`）
- Docker（镜像构建）
- Kubernetes 集群（kind / minikube / 生产集群，用于运行时测试）

### 1. 生成 proto 代码

```bash
make proto-gen        # 输出到 ./gen/{go,python}
```

### 2. 构建某个服务

```bash
make build-chaos-runner
ls bin/chaos-runner
```

### 3. 跑单元测试

```bash
make test-chaos-runner
```

### 4. 构建 Docker 镜像

```bash
make docker-build-chaos-runner
```

### 5. Lint

```bash
make lint             # 需安装 golangci-lint
```

---

## chaos-runner —— 首个业务完整实现

`chaos-runner` 是目前唯一完成业务逻辑的服务，能力包括：

- 通过 gRPC 接收注入/回收请求（`InjectFault` / `RecoverFault` / `RecoverAll` / `GetExperimentStatus` / `ListExperiments`）
- **6 条安全护栏**：命名空间前缀、managed-by 标签、drill-id 匹配、并发上限、mode=all 自动降级、duration 上限
- **8 种 P0 故障** → Chaos Mesh CR（NetworkChaos / PodChaos / StressChaos）
- 通过 dynamic informer 监听 CR 状态机：`Injecting → Running → Finished`
- 兜底回收：`maxDuration + 60s` 后由 Reaper 清理残留
- 事件发布到 Kafka topic `sre-gym.chaos`（`chaos.injected` / `chaos.recovered`）
- Prometheus 指标：`sregym_chaos_inject_total` / `sregym_chaos_active_experiments` / `sregym_chaos_guardrail_reject_total`
- 持久化到 PostgreSQL 表 `chaos_experiments`

```bash
cd services/chaos-runner
go test ./... -v
# 12 个 builder 用例 + 7 个 guardrail 用例
```

---

## 后续开发路线

按设计文档与当前实际进度，把落地拆成 5 个阶段（详见 [`ARCHITECTURE.md`](ARCHITECTURE.md)）：

| 阶段 | 周数 | 主题 | 状态 |
|------|------|------|------|
| P0 地基补全 | 1-2 | proto-gen、Kafka 真实发送、e2e 烟测、空目录清理 | ⏳ 立即 |
| P1 MVP 压测 | 6 | load-runner 业务 + agent-gateway 最小循环 | 🔜 |
| P2 环境自动化 | 8 | env-manager + provisioner + DrillEnvironment Controller | 🔜 |
| P3 编排联动 | 6 | drill-orchestrator 状态机 + agent-gateway 完善 | 🔜 |
| P4 可观测分析 | 6 | collector + analyzer + java-analyzer + 知识库 | 🔜 |
| P5 入口与持续交付 | 4 | Web Console / CLI / OpenAPI + CI/CD + 全套 Helm | 🔜 |

合计约 **31 周**（≈ 7-8 个月）可达到完整 MVP。

各阶段详细任务拆解、依赖关系、风险对策：见 [`ARCHITECTURE.md`](ARCHITECTURE.md#10-推荐下一步按优先级)。

---

## 设计文档（v1.0）

[`design/`](design/) 目录共 10 份：

1. [整体方案设计](design/SRE健身房_整体方案设计.md) — 总方案
2. [微服务架构方案](design/SRE健身房_微服务架构方案.md) — 微服务架构
3. [跨服务横切契约](design/SRE健身房_跨服务横切契约.md) — **横切契约（开发前必读）**
4. [演练编排服务](design/SRE健身房_演练编排服务详细设计.md) — drill-orchestrator
5. [智能体网关服务](design/SRE健身房_智能体网关服务详细设计.md) — agent-gateway
6. [环境生命周期服务](design/SRE健身房_环境生命周期服务详细设计.md) — env-manager + provisioner
7. [压测执行服务](design/SRE健身房_压测执行服务详细设计.md) — load-runner
8. [故障注入服务](design/SRE健身房_故障注入服务详细设计.md) — chaos-runner
9. [数据采集与分析服务](design/SRE健身房_数据采集与分析服务详细设计.md) — collector + analyzer
10. [Java 运行时分析服务](design/SRE健身房_Java运行时分析服务详细设计.md) — java-analyzer

> ⚠ 设计文档以中文撰写（团队工作语言），代码标识符、gRPC、PR 描述统一使用英文。

---

## 横切契约（已定版）

来自 [`design/SRE健身房_跨服务横切契约.md`](design/SRE健身房_跨服务横切契约.md)——所有服务必须遵守的跨服务约定：

- **drill_id 格式**：`drill-{service}-{yyyyMMddHHmmss}-{rand6}`，必须出现在 gRPC metadata `x-drill-id`、事件 payload、K8s label `sre-gym/drill-id`、结构化日志、高基数 Prometheus 维度
- **事件总线**：Kafka，topic 命名 `sre-gym.{domain}`，CloudEvents 1.0 JSON 信封，至少一次投递，消费者需幂等
- **命名空间**：`sre-gym-system` / `sre-gym-engine`（平台）、`chaos-mesh`（Chaos Mesh 控制面）、`drill-*`（演练沙箱，必带 `managed-by=sre-gym` + `sre-gym/drill-id` 标签）
- **错误码**：[`proto/common/errors.proto`](proto/common/errors.proto) 定版（OK / INVALID_ARGUMENT / UNAUTHORIZED_TOOL / NOT_FOUND / GUARDRAIL_REJECTED / QUOTA_EXCEEDED / INTERNAL / DOWNSTREAM_TIMEOUT / ABORTED / MAX_ITERATIONS）
- **RBAC**：每个服务独立 ServiceAccount + 最小权限 ClusterRole

任何对横切契约的修改（新增事件、改字段、调整标识符）必须经全体服务负责人评审。

---

## 贡献指南

当前处于早期建设阶段，特别欢迎以下方向的贡献：

1. **proto 代码生成** — `make proto-gen` 是首要卡点
2. **服务业务实现** — 8 个骨架服务都需要补充业务
3. **Kubernetes 资源** — 多数服务缺 RBAC / Helm / Dockerfile
4. **e2e 测试** — chaos-runner 是首个有 kind 测试目标的服务

涉及契约的修改（proto / 事件 / 错误码 / 标识符）请先开 issue 评审，避免破坏下游。

---

## 许可证

TBD

---

## 维护团队

SRE 平台工程组
