# SRE 健身房 · 镜像清单与微服务架构方案

**版本** v1.0
**配套文档** 《SRE 健身房 整体方案设计》
**受众** 平台工程团队 / 架构评审

---

## 目录

1. [镜像登记清单](#1-镜像登记清单)
2. [微服务架构总览](#2-微服务架构总览)
3. [服务清单与职责](#3-服务清单与职责)
4. [服务间通信](#4-服务间通信)
5. [数据存储设计](#5-数据存储设计)
6. [服务部署与扩缩容](#6-服务部署与扩缩容)
7. [可观测性与治理](#7-可观测性与治理)
8. [技术栈选型](#8-技术栈选型)

---

## 1. 镜像登记清单

隔离集群下，**任何要在集群里跑的镜像都必须先在私有仓里存在**。最容易遗漏的是 Operator 自身的控制器镜像，以及 Operator 拉起中间件时附带的初始化容器、exporter、sidecar 镜像。漏登记会导致中间件 Pod 起来一半卡在 `ImagePullBackOff`。

按四类完整登记。

### 1.1 第一类：Operator 控制器镜像

Operator 自身要先跑起来，才能去拉中间件。

| 中间件 | Operator 控制器镜像（示例，需核对实际版本） | 易漏的附属镜像 |
|--------|---------------------------------------------|---------------|
| MySQL | `mysql/mysql-operator` 或 `percona/percona-server-mysql-operator` | Percona 需 orchestrator、router、haproxy 镜像 |
| PostgreSQL | `ghcr.io/cloudnative-pg/cloudnative-pg` | - |
| Kafka | `quay.io/strimzi/operator` | strimzi 还需 kafka、kafka-bridge、maven-builder 等 |
| Redis | `ghcr.io/ot-container-kit/redis-operator/redis-operator` | redis-sentinel 镜像 |
| MongoDB | `quay.io/mongodb/mongodb-kubernetes-operator` | mongodb-agent、readinessprobe |
| Elasticsearch | `docker.elastic.co/eck/eck-operator` | - |
| RabbitMQ | `rabbitmqoperator/cluster-operator` | - |

### 1.2 第二类：中间件运行镜像

被 Operator 拉起的实际中间件进程镜像，分散在多个私有仓。

| 资源 | 运行镜像（示例） | 私有仓位置 |
|------|-----------------|-----------|
| MySQL | `mysql:8.0` | harbor |
| Kafka | `strimzi/kafka:x.x-kafka-3.6.0` | harbor |
| Zookeeper | 随 Strimzi 同镜像 | harbor |
| Redis | `bitnami/redis:7.2` | nexus |
| MongoDB | `mongo:7.0` | 待定 |
| Elasticsearch | `elasticsearch:8.x` | 待定 |
| RabbitMQ | `rabbitmq:3.13-management` | 待定 |

### 1.3 第三类：附属镜像（最易遗漏）

这类镜像不直接对应一个中间件，而是 Operator 编排过程中附带拉起的。**漏了会导致中间件启动卡在 init 阶段。**

| 类别 | 典型镜像 | 用途 |
|------|---------|------|
| Exporter | `mysqld-exporter` / `kafka-exporter` / `redis-exporter` | Prometheus 指标采集 |
| Init 容器 | `busybox` / `bitnami/os-shell` | 权限设置、配置生成 |
| 备份恢复 | 各中间件的 backup 工具镜像 | 数据备份（演练可能不需要，但 Operator 默认会拉） |
| 探针/工具 | `mongodb-agent`、`readinessprobe` 等 | 健康检查 |

### 1.4 第四类：平台自身镜像

健身房平台的所有组件镜像。

| 组件 | 镜像 |
|------|------|
| JMeter | `justb4/jmeter`（Controller + Agent 同镜像） |
| Chaos Mesh | `chaos-mesh/chaos-mesh`、`chaos-mesh/chaos-daemon`、`chaos-mesh/chaos-dashboard` |
| Toxiproxy | `ghcr.io/shopify/toxiproxy` |
| Mock | `wiremock/wiremock` |
| 镜像同步 | `quay.io/skopeo/stable` |
| 平台自研服务 | 各微服务镜像（见第 3 章）+ Webhook + 租约 Controller |

### 1.5 登记模板

每个镜像登记一行，补全后并入整体方案 6.8 的镜像映射表。

```yaml
images:
  <logical-name>:
    category: operator | middleware | sidecar | platform
    version: "x.x"
    public:  "<公网完整地址>"
    private: "<harbor 或 nexus 完整地址>"
    synced:  false        # skopeo 同步完成后置 true
    notes:   "用途说明"
```

> **可靠做法**：不要凭记忆列镜像。先在一个可联网的环境用对应 Operator 跑起一个真实中间件实例，用 `kubectl get pods -o jsonpath` 或 Trivy 把它实际拉取的所有镜像 dump 出来，比照登记。这样能抓到所有附属镜像。

---

## 2. 微服务架构总览

健身房平台自身采用微服务架构，分四层：

```
┌────────────────────────────────────────────────────┐
│  接入层    API Gateway · BFF · 认证鉴权              │
└──────────────────────┬─────────────────────────────┘
                       │
┌──────────────────────▼─────────────────────────────┐
│  编排层（控制面）                                    │
│  drill-orchestrator · agent-gateway                 │
│  env-manager · analyzer                             │
└──────────────────────┬─────────────────────────────┘
                       │
┌──────────────────────▼─────────────────────────────┐
│  执行层（数据面）                                    │
│  load-runner · chaos-runner                         │
│  provisioner · collector                            │
└──────────────────────┬─────────────────────────────┘
                       │
┌──────────────────────▼─────────────────────────────┐
│  数据与基础设施层                                    │
│  PostgreSQL · 对象存储+向量库 · 事件总线 · 演练沙箱  │
└────────────────────────────────────────────────────┘
```

**设计原则**：

- **控制面与数据面分离**：编排层负责决策（轻量、有状态流程），执行层负责干活（重负载、可弹性扩展）
- **所有服务无状态**：状态外置到 PostgreSQL / 事件总线，服务本身可任意水平扩展
- **同步走 gRPC，异步走事件总线**：跨服务的实时调用用 gRPC，长流程编排和解耦用事件
- **单一职责**：每个服务边界清晰，可独立部署、独立演进

---

## 3. 服务清单与职责

### 3.1 接入层

**api-gateway**
统一入口，负责路由、限流、认证鉴权（对接企业 SSO / OAuth2）。所有外部请求先过网关。

**bff（Backend for Frontend）**
为 Web 控制台聚合多个后端服务的数据，避免前端直接调用多个微服务。例如"演练详情页"需要同时拿编排状态、实时指标、报告，由 BFF 聚合。

### 3.2 编排层（控制面）

**drill-orchestrator（演练编排服务）**
整个演练生命周期的总控，内部是一个工作流状态机（基于 LangGraph 或 Temporal）。职责：

- 接收演练请求，驱动"规划 → 环境就绪 → 执行 → 分析"全流程
- 维护演练状态，支持中断恢复、人工审批节点
- 协调下游各执行服务的调用时序

**agent-gateway（Agent 网关服务）**
统一封装所有 LLM Agent 调用，对编排层屏蔽底层模型差异。职责：

- 管理多个专职 Agent（规划、压测配置、故障注入、分析）
- LLM 调用的统一入口：Prompt 管理、Token 限流、模型路由、结果缓存
- Function Calling 工具注册与分发

**env-manager（环境管理服务）**
管理演练环境的租约生命周期。职责：

- 维护 `DrillEnvironment` CRD，对接租约 Controller
- 执行三种生命周期策略（auto-release / retain-on-idle / pinned）
- 资源配额检查、成本核算
- 环境状态查询（供 BFF 展示）

**analyzer（报告分析服务）**
消费运行态遥测数据，生成可用性诊断报告。职责：

- 关联 Trace / Metrics / Logs 做多维分析
- 调用 analysis Agent 识别可用性设计问题
- 生成结构化报告并归档到知识库

### 3.3 执行层（数据面）

**load-runner（压测执行服务）**
JMeter 全链路压测的执行者。职责：

- 调用 agent-gateway 生成 JMX 脚本
- 弹性拉起 JMeter Controller + Agent 集群
- 实时监控压测指标，触发自动熔断
- 拉取聚合报告交给 analyzer

**chaos-runner（故障注入服务）**
故障注入的执行者，内含 Chaos 执行网关。职责：

- 接收故障注入指令，经安全护栏校验
- 路由到对应 Chaos 工具 Adapter（Chaos Mesh / Toxiproxy 等）
- 故障实验的状态跟踪与自动回收

**provisioner（中间件供给服务）**
演练环境中间件的供给者。职责：

- 对接各中间件 Operator，按 `DrillEnvironment` 声明拉起中间件
- Schema 同步、数据脱敏种子、热 Key 预热等沙箱初始化
- 配置注入（LLM 语义识别连接串并替换为沙箱地址）

**collector（采集聚合服务）**
可观测性数据的统一采集入口。职责：

- 对接 Prometheus / Jaeger / Loki，按演练时间窗口拉取数据
- 数据预处理、降采样、格式归一
- 为 analyzer 提供查询接口，为 load-runner 提供实时指标流

---

## 4. 服务间通信

### 4.1 同步通信（gRPC）

实时、需要立即响应的调用走 gRPC：

| 调用方 | 被调方 | 场景 |
|--------|--------|------|
| drill-orchestrator | env-manager | 申请/查询环境状态 |
| drill-orchestrator | load-runner | 启动压测、查询进度 |
| drill-orchestrator | chaos-runner | 注入故障、查询实验状态 |
| load-runner / chaos-runner | agent-gateway | 请求 LLM 生成脚本/决策 |
| analyzer / load-runner | collector | 查询遥测数据 |

### 4.2 异步通信（事件总线）

长流程、解耦、广播类的走事件总线（Kafka 或 NATS）。关键事件：

| 事件 | 发布者 | 订阅者 | 说明 |
|------|--------|--------|------|
| `drill.created` | drill-orchestrator | env-manager | 触发环境准备 |
| `env.ready` | env-manager | drill-orchestrator | 环境就绪，可开始演练 |
| `env.idle` / `env.terminated` | 租约 Controller | env-manager | 环境状态变更 |
| `loadtest.completed` | load-runner | analyzer | 压测完成，触发分析 |
| `chaos.injected` / `chaos.recovered` | chaos-runner | collector, analyzer | 故障事件，打标到时间线 |
| `report.generated` | analyzer | bff, 知识库 | 报告生成完成 |

> **为什么演练事件用事件总线**：演练是一个可能持续数十分钟的长流程，各阶段异步推进。用事件驱动让编排服务不必阻塞等待，也方便后续接入审计、通知、知识沉淀等旁路消费者。

---

## 5. 数据存储设计

| 存储 | 选型 | 用途 |
|------|------|------|
| 关系型 | PostgreSQL | 演练记录、环境租约元数据、用户与权限、审计日志 |
| 对象存储 | MinIO / S3 | 报告归档、Trace 快照、JMX 脚本版本、指标快照 |
| 向量库 | pgvector / Milvus | 演练知识库（历史经验检索，供 Agent 参考） |
| 缓存 | Redis | Agent 结果缓存、会话状态、分布式锁 |
| 事件总线 | Kafka / NATS | 服务间异步事件 |

> **注意**：这里的存储是**平台自身**的数据存储，与被演练应用的沙箱中间件完全隔离，部署在独立的 `sre-gym-system` Namespace。

### 5.1 演练知识库的价值

每次演练的报告、发现的问题、对应的修复建议都向量化存入知识库。后续演练时，规划 Agent 和分析 Agent 可以检索相似历史案例，做到"经验复用"——例如某服务上次演练发现的重试风暴问题，这次能主动提醒关注。

---

## 6. 服务部署与扩缩容

### 6.1 部署形态

所有平台服务部署在独立的 `sre-gym-system` Namespace，与演练沙箱（`drill-*` Namespace）隔离。

| 服务 | 副本策略 | 扩缩容依据 |
|------|---------|-----------|
| api-gateway / bff | 固定 2-3 副本 | QPS |
| drill-orchestrator | 固定 2 副本（主备） | 并发演练数 |
| agent-gateway | HPA 弹性 | LLM 请求队列长度 |
| env-manager | 固定 2 副本 | - |
| analyzer | HPA 弹性 | 待分析任务队列 |
| load-runner | HPA 弹性 | 进行中的压测任务数 |
| chaos-runner | 固定 2 副本 | - |
| provisioner | HPA 弹性 | 待供给环境数 |
| collector | HPA 弹性 | 数据拉取负载 |

### 6.2 资源隔离

平台服务与演练沙箱用不同的 PriorityClass：

- 平台服务：`system-cluster-critical` 或高优先级，保证控制面稳定
- 演练沙箱：低优先级（见整体方案 6.7），资源紧张时优先驱逐

---

## 7. 可观测性与治理

健身房平台自身也要被监控——"监控演练平台的可观测性"。

- **Metrics**：每个服务暴露 Prometheus 指标（请求量、延迟、错误率、队列长度）
- **Trace**：服务间调用全链路追踪（用 OpenTelemetry 自动埋点），便于定位跨服务问题
- **Logs**：结构化日志统一收集到 Loki
- **服务治理**：通过 Service Mesh（Istio）或框架内置能力实现服务间的熔断、重试、限流——毕竟一个 SRE 平台自己更要做好可用性设计

> **自举原则**：健身房平台自己也应该定期"进健身房演练"，用平台对自身做混沌测试，确保它在故障下依然可靠。

---

## 8. 技术栈选型

| 维度 | 推荐 | 备注 |
|------|------|------|
| 服务框架 | Go（执行层）/ Python（Agent 相关） | 执行层重性能用 Go，Agent 层贴近 LLM 生态用 Python |
| 工作流引擎 | Temporal / LangGraph | 长流程编排、状态持久化、重试 |
| 服务通信 | gRPC（同步）+ Kafka/NATS（异步） | - |
| API 网关 | Kong / APISIX | 限流、认证、路由 |
| 服务网格 | Istio | 服务治理 + 全链路 Trace（可选） |
| 关系库 | PostgreSQL | 平台元数据 |
| 对象存储 | MinIO | 私有化部署友好 |
| 向量库 | pgvector | 与 PostgreSQL 同栈，运维简单 |
| 缓存 | Redis | - |
| 容器编排 | Kubernetes | - |
| 部署 | Helm + ArgoCD | GitOps 持续部署 |

### 8.1 服务边界划分原则

划分微服务时遵循的判断标准：

- **按变化频率**：Agent / Prompt 逻辑变化快，独立成 agent-gateway，避免频繁发布影响编排核心
- **按资源特征**：load-runner 是重 CPU/内存的弹性负载，独立部署便于单独扩缩
- **按故障域**：chaos-runner 直接操作破坏性动作，独立隔离，故障不波及编排
- **按数据归属**：env-manager 独占环境租约数据，是该数据的唯一写入方

---

*文档版本：v1.0 · 配套《SRE 健身房 整体方案设计》*
*维护团队：SRE 平台工程组*
