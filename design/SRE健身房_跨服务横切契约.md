# SRE 健身房 · 跨服务横切契约文档

**版本** v1.0（开发启动前必读）
**性质** 契约层——所有服务必须共同遵守的跨服务约定
**配套** 九份服务设计文档的统一基础
**状态** 开发前定版，变更需全体评审

---

## 为什么需要这份文档

九个服务由不同人/小组并行开发。凡是跨越服务边界的东西——事件格式、接口定义、标识符、命名空间、错误码——必须**一处定义、各方共用**，否则联调阶段会出现"我发的事件你解析不了""drill_id 格式两边不一致"等问题。本文档就是这层契约，它不重复各服务的内部设计，只固定服务之间的约定。

**修改规则**：本文档的任何变更（新增事件、改字段、调整标识符规则）必须经全体服务负责人评审，并同步更新依赖方。开发期间以本文档为准，与各服务设计文档冲突时以本文档为准。

---

## 目录

1. [核心标识符规范](#1-核心标识符规范)
2. [事件总线契约](#2-事件总线契约)
3. [gRPC 与 proto 组织](#3-grpc-与-proto-组织)
4. [Namespace 与标签约定](#4-namespace-与标签约定)
5. [RBAC 边界总表](#5-rbac-边界总表)
6. [错误码与错误归一](#6-错误码与错误归一)
7. [可观测性约定](#7-可观测性约定)
8. [安全护栏责任边界](#8-安全护栏责任边界)
9. [服务依赖与启动顺序](#9-服务依赖与启动顺序)
10. [契约校验与测试](#10-契约校验与测试)

---

## 1. 核心标识符规范

跨服务传递的标识符必须格式统一、全局一致。

### 1.1 标识符清单

| 标识符 | 格式 | 生成方 | 说明 |
|--------|------|--------|------|
| `drill_id` | `drill-{service}-{yyyyMMddHHmmss}-{rand6}` | drill-orchestrator | 演练全局关联键，贯穿所有服务 |
| `drill_namespace` | `drill-{service}-{rand}` | env-manager | 演练沙箱 Namespace，与 drill_id 内 rand 段对应 |
| `experiment_id` | UUID v4 | chaos-runner | 单个故障原子实验 ID |
| `load_test_id` | UUID v4 | load-runner | 单次压测 ID |
| `env_id` | 同 DrillEnvironment CRD name | env-manager | 环境租约 ID |
| `agent_session_id` | UUID v4 | agent-gateway | 单次 Agent 会话 ID |
| `scene_id` | `scene-{purpose}-{seq}` | orchestrator/Agent | 演练场景 ID |

### 1.2 drill_id 是第一关联键

`drill_id` 由 orchestrator 在演练触发时生成，**必须随所有跨服务调用和事件传递**。它是把分散在各服务的数据（故障实验、压测、遥测、分析报告）关联到同一次演练的唯一依据。

```
约定：
- 每个 gRPC 请求的 context 必带 drill_id
- 每个事件的 payload 必带 drill_id
- 每条审计日志、每个 Prometheus 指标（高基数除外）必带 drill_id 维度
- 演练 Namespace 的标签 sre-gym/drill-id 必须等于 drill_id
```

### 1.3 标识符传递载体

| 载体 | 字段 |
|------|------|
| gRPC | metadata 头 `x-drill-id` + 请求体显式字段 |
| 事件 | payload 顶层 `drill_id` |
| K8s 资源 | label `sre-gym/drill-id` |
| 日志 | 结构化字段 `drill_id` |

---

## 2. 事件总线契约

### 2.1 事件总线选型与约定

- 选型：Kafka（或 NATS），部署在 sre-gym-system
- Topic 命名：`sre-gym.{domain}`，如 `sre-gym.drill`、`sre-gym.chaos`、`sre-gym.load`
- 消息格式：CloudEvents 1.0 规范的 JSON
- 投递语义：至少一次（at-least-once），消费者需幂等

### 2.2 统一事件信封

所有事件遵循统一信封（CloudEvents 风格）：

```json
{
  "specversion": "1.0",
  "id": "evt-uuid",
  "source": "chaos-runner",
  "type": "chaos.injected",
  "time": "2025-06-02T10:30:00.123Z",
  "drill_id": "drill-order-service-20250602103000-a3f2c1",
  "data": { }
}
```

`drill_id` 提到信封顶层（虽非 CloudEvents 标准字段，但作为全局关联键置顶，便于消费者过滤）。

### 2.3 事件全集（定版）

下表是所有跨服务事件的权威清单。生产方和消费方都以此为准。

| 事件 type | 生产方 | 消费方 | data 关键字段 | 用途 |
|-----------|--------|--------|--------------|------|
| `deploy.completed` | CI/CD（外部） | orchestrator | service, version | 发布后自动演练触发 |
| `drill.created` | orchestrator | env-manager | service, middleware, lifecycle | 触发环境准备 |
| `drill.executing` | orchestrator | collector, java-analyzer | scene_id | 演练开始执行，打时间线起点、attach 探针 |
| `drill.finished` | orchestrator | analyzer, java-analyzer, env-manager | result | 执行完成，触发分析、按租约处理环境 |
| `drill.archived` | orchestrator | 知识库 | report_ref | 归档完成 |
| `env.ready` | env-manager | orchestrator | env_id, namespace | 环境就绪，可进入执行 |
| `env.idle` | env-manager | （监控/看板） | env_id | 环境转空闲 |
| `env.terminated` | env-manager | （监控/看板） | env_id | 环境已回收 |
| `chaos.injected` | chaos-runner | collector, java-analyzer | experiment_id, fault_type, target, params | 故障原子注入，打时间线 |
| `chaos.recovered` | chaos-runner | collector, java-analyzer | experiment_id | 故障原子恢复 |
| `loadtest.started` | load-runner | collector | load_test_id, target_tps | 压测起点 |
| `loadtest.completed` | load-runner | analyzer | load_test_id, report_ref | 压测完成，触发分析 |
| `loadtest.aborted` | load-runner | orchestrator | load_test_id, reason | 熔断，触发联动回收故障原子 |
| `java_analysis.completed` | java-analyzer | analyzer | findings_ref | 代码级诊断完成，供合并 |
| `report.generated` | analyzer | orchestrator, 知识库, bff | report_ref | 总报告完成 |

### 2.4 事件 data 字段定义（关键事件）

```json
// chaos.injected
{
  "experiment_id": "uuid",
  "fault_type": "NETWORK_DELAY",
  "target_namespace": "drill-order-service-a3f2",
  "target_label": "app=payment-service",
  "params": { "delay_ms": 3500, "duration_seconds": 120 },
  "started_at": "2025-06-02T10:31:00Z",
  "ends_at": "2025-06-02T10:33:00Z"
}

// loadtest.aborted
{
  "load_test_id": "uuid",
  "reason": "错误率 8.2% 超限",
  "aborted_at": "2025-06-02T10:32:15Z"
}

// report.generated
{
  "report_ref": "s3://sre-gym-reports/drill-xxx.json",
  "health_score": 72,
  "has_code_analysis": true,
  "issue_count": 3
}
```

> 完整 data schema 维护在 proto 仓的 `events/` 目录（见第 3 章），本表给关键字段；新增字段向后兼容（只增不改不删）。

### 2.5 消费幂等要求

至少一次投递意味着事件可能重复。消费方必须幂等：

- collector 打时间线：按 `(drill_id, event.id)` 去重
- analyzer 触发分析：按 drill_id 加锁，重复 drill.finished 不重复出报告
- orchestrator 熔断联动：RecoverAll 本身幂等（已回收的故障原子重复回收无副作用）

---

## 3. gRPC 与 proto 组织

### 3.1 proto 单仓管理

所有服务的 proto 定义集中在一个独立仓库 `sre-gym-proto`，各服务作为依赖引入，避免接口定义分散、版本不一致。

```
sre-gym-proto/
├── common/
│   ├── context.proto        # AgentContext、drill_id 等公共类型
│   ├── selector.proto       # 目标选择器（chaos/load 共用）
│   └── errors.proto         # 统一错误码
├── events/                  # 事件 data schema
│   ├── drill_events.proto
│   ├── chaos_events.proto
│   └── load_events.proto
├── orchestrator/v1/
├── agent_gateway/v1/
├── chaos_runner/v1/
├── load_runner/v1/
├── env_manager/v1/
├── provisioner/v1/
├── collector/v1/
├── analyzer/v1/
└── java_analyzer/v1/
```

### 3.2 公共类型（必须共用）

```protobuf
// common/context.proto —— 所有跨服务请求都带
message DrillContext {
  string drill_id          = 1;   // 全局关联键
  string target_namespace  = 2;   // 演练 Namespace
  string requested_by      = 3;   // 调用方/发起人（审计）
  string trace_id          = 4;   // 分布式追踪 ID
}

// common/selector.proto —— chaos-runner 与 load-runner 共用目标选择
message Selector {
  map<string, string> label_selectors = 1;
  repeated string     pods             = 2;
  ModeType mode        = 3;
  string   mode_value  = 4;
}
enum ModeType { MODE_ONE = 0; MODE_ALL = 1; MODE_FIXED = 2; MODE_FIXED_PERCENT = 3; }
```

### 3.3 版本与兼容

- proto 包名带版本：`sregym.chaos.v1`
- 字段只增不改不删（向后兼容）；破坏性变更升 v2 并双跑过渡
- CI 集成 buf breaking 检查，阻止破坏性变更合入

### 3.4 通信方式约定

| 场景 | 方式 |
|------|------|
| 实时请求-响应（编排调执行、Agent 调工具） | gRPC unary |
| 流式（Agent 推理过程、实时指标） | gRPC server stream |
| 长流程解耦、广播 | 事件总线 |

> 原则：需要立即拿结果用 gRPC；触发动作后不等结果、或多方关注用事件。两者不混用同一语义。

---

## 4. Namespace 与标签约定

### 4.1 Namespace 划分（定版）

| Namespace | 用途 | 谁创建 |
|-----------|------|--------|
| `sre-gym-system` | 平台所有微服务 + Temporal + PostgreSQL + Redis + 事件总线 | 部署时 |
| `sre-gym-engine` | JMeter 压测引擎 Pod | load-runner 动态管理 |
| `chaos-mesh` | Chaos Mesh 控制面 | 基础设施安装 |
| `monitoring` | Prometheus/Jaeger/Loki | 基础设施安装 |
| `drill-{service}-{rand}` | 演练沙箱（应用+中间件） | env-manager 动态创建 |

### 4.2 标签约定（定版）

所有由平台创建的 K8s 资源必须带统一标签，便于查询、回收、审计、Watch 过滤。

```yaml
# 演练 Namespace 标签
metadata:
  labels:
    managed-by: sre-gym              # 标识平台管理（护栏校验依据）
    sre-gym/drill-id: "{drill_id}"   # 关联演练（必须等于 drill_id）
    sre-gym/owner: "{team}"          # 归属团队
    network-access: "private"        # public|private（集群级，镜像解析依据）

# 平台创建的资源（CR、Pod、Job 等）通用标签
metadata:
  labels:
    sre-gym/managed-by: "{service-name}"   # 哪个服务创建的，如 chaos-runner
    sre-gym/drill-id: "{drill_id}"
    sre-gym/experiment-id: "{exp_id}"      # 故障原子 CR 专用
```

### 4.3 标签的护栏作用

多处安全校验依赖标签，必须严格遵守：

- chaos-runner 注入前校验目标 Namespace 有 `managed-by: sre-gym` 且 `sre-gym/drill-id` 匹配
- 租约 Controller 按 `sre-gym/drill-id` 识别和回收资源
- 镜像解析按 `network-access` 决定拉取源
- 各服务 Watch CR 时按 `sre-gym/managed-by` 过滤

---

## 5. RBAC 边界总表

各服务 ServiceAccount 的权限边界汇总（最小权限）。这是防误操作生产的关键防线。

| 服务 | 可操作资源 | 范围限定 | 对生产 |
|------|-----------|---------|--------|
| orchestrator | 无直接 K8s 操作（经下游） | - | 无 |
| env-manager | DrillEnvironment CRD、Namespace、ResourceQuota | drill-* | 无 |
| provisioner | 中间件 Operator CR、ConfigMap/Secret/Service | drill-* 写 | **只读**（克隆 Schema/配置） |
| chaos-runner | Chaos Mesh CR | **仅 drill-***（强制校验） | 无 |
| load-runner | Job/Deployment/ConfigMap/PVC | sre-gym-engine | 读 drill-* 的 Service |
| java-analyzer | attach JVM（探针） | 仅 drill-* 的 Java Pod | 无 |
| collector | 无写操作 | - | 读 monitoring |
| analyzer | 无 K8s 操作 | - | 无 |
| agent-gateway | 无 K8s 操作（经下游分发） | - | 无 |

### 5.1 铁律

- **没有任何服务对生产有写权限**。provisioner 的生产只读权限仅用于克隆 Schema 和配置。
- chaos-runner、java-analyzer 等破坏性/侵入性操作**强制限定 drill-* Namespace**，从 RBAC 和代码校验双重保证。
- 建议用 OPA/Kyverno 集群策略再加一层：拒绝任何平台 SA 在 drill-* 之外创建 Chaos CR。

---

## 6. 错误码与错误归一

### 6.1 统一错误码

```protobuf
// common/errors.proto
enum ErrorCode {
  OK = 0;
  // 4xx 调用方错误
  INVALID_ARGUMENT     = 400;
  UNAUTHORIZED_TOOL    = 403;   // Agent 越权调用工具
  NOT_FOUND            = 404;
  // 护栏拒绝（业务安全）
  GUARDRAIL_REJECTED   = 422;   // 被安全护栏拒绝（含降级）
  QUOTA_EXCEEDED       = 429;   // 配额/并发超限
  // 5xx 服务端
  INTERNAL             = 500;
  DOWNSTREAM_TIMEOUT   = 504;   // 下游超时
  // 业务态
  ABORTED              = 600;   // 演练熔断中止
  MAX_ITERATIONS       = 601;   // Agent 循环超限
}

message Error {
  ErrorCode code = 1;
  string    message = 2;        // 人类可读
  string    detail  = 3;        // 调试详情
  bool      retriable = 4;      // 是否可重试
}
```

### 6.2 错误归一（agent-gateway 重点）

下游各种错误（gRPC status、业务拒绝、超时）由 agent-gateway 统一转成 Agent 可理解的结构化错误，让 Agent 据此调整决策。例如 chaos-runner 返回 `GUARDRAIL_REJECTED`（故障范围被降级），归一后告诉 Agent"实际影响范围已从 all 降为 30%"，Agent 据此修正后续判断。

### 6.3 重试约定

- `retriable=true` 的错误（如 DOWNSTREAM_TIMEOUT）调用方可重试，需带退避
- 护栏拒绝、越权等 `retriable=false`，重试无意义
- 重试不得放大破坏：故障注入类操作重试前先查 experiment 是否已创建（幂等）

---

## 7. 可观测性约定

### 7.1 指标命名规范

- 前缀 `sregym_`，按服务分组：`sregym_chaos_inject_total`、`sregym_load_test_total`
- 必带维度：`service`（哪个服务）、关键业务维度（fault_type、result 等）
- `drill_id` 作为维度需谨慎（高基数）——只在低频指标用，高频指标不带

### 7.2 分布式追踪

- 全平台用 OpenTelemetry，trace_id 经 `DrillContext.trace_id` 跨服务传递
- 一次演练的完整调用链（orchestrator → env-manager → provisioner → ...）可端到端追踪
- 平台自身的 trace 与被演练应用的 trace 用不同 service.name 区分，避免混淆

### 7.3 审计日志

全自动模式下审计尤其重要。统一审计字段：

```json
{
  "ts": "...", "drill_id": "...", "service": "chaos-runner",
  "action": "inject_fault", "actor": "fault-decision-agent",
  "target": "...", "params": {}, "result": "success|rejected|error",
  "reason": "..."
}
```

所有破坏性操作、Agent 决策、工具调用（含越权拦截）全量审计。审计独立存储，不可篡改。

---

## 8. 安全护栏责任边界

护栏分布在多个服务，明确各层职责，避免重复实现或遗漏。

```
请求链路上的护栏层（从上到下）：
┌────────────────────────────────────────────┐
│ agent-gateway：工具授权 + 参数 Schema 校验    │  谁能调什么
├────────────────────────────────────────────┤
│ orchestrator：审批策略 + 风险等级            │  这次演练要不要批
├────────────────────────────────────────────┤
│ 各执行服务：业务安全护栏                      │  这次调用安不安全
│  - chaos-runner：Namespace 校验/范围/时长     │
│  - load-runner：熔断阈值/最大时长             │
│  - env-manager：配额                          │
├────────────────────────────────────────────┤
│ K8s 层：RBAC + NetworkPolicy + ResourceQuota │  最后兜底
├────────────────────────────────────────────┤
│ 资源自身：Chaos Mesh CR duration 自动恢复     │  失控也能自愈
└────────────────────────────────────────────┘
```

### 8.1 责任不重叠原则

| 护栏 | 唯一责任方 | 不在别处重复实现 |
|------|-----------|-----------------|
| 工具授权（谁能调） | agent-gateway | 下游不重复判断角色权限 |
| 故障范围/时长 | chaos-runner | gateway 不实现故障业务护栏 |
| 压测熔断 | load-runner | orchestrator 不实现熔断逻辑 |
| 环境配额 | env-manager | 别处不重复算配额 |
| Namespace 隔离 | K8s NetworkPolicy + 各服务校验 | 双层（代码校验 + 网络策略） |

> 唯一允许"双层"的是 Namespace 隔离（代码校验 + NetworkPolicy）和故障自动恢复（chaos-runner 兜底回收 + Chaos Mesh CR duration），因为这两处是最后防线，值得冗余。

---

## 9. 服务依赖与启动顺序

### 9.1 依赖关系

```
基础设施（先就绪）：
  K8s · Chaos Mesh · Prometheus/Jaeger/Loki · 私有镜像仓
  Temporal · PostgreSQL · Redis · Kafka · LLM 后端(vLLM)
  各中间件 Operator · 镜像重写 Webhook

平台服务（依赖基础设施）：
  agent-gateway ─┐
  collector     ─┤（被多方依赖，先起）
                 │
  env-manager ───┤
  provisioner ───┤（依赖 env-manager、agent-gateway）
  chaos-runner ──┤（依赖 Chaos Mesh）
  load-runner ───┤（依赖 collector）
  java-analyzer ─┤（依赖 agent-gateway）
  analyzer ──────┤（依赖 collector、java-analyzer）
                 │
  orchestrator ──┘（依赖几乎所有，最后起）
```

### 9.2 启动健壮性

- 服务启动时若依赖未就绪，进入重试等待而非崩溃（readiness 探针未通过不接流量）
- orchestrator 依赖最多，最后启动；但它通过事件和 gRPC 调用，下游短暂不可用时演练请求排队，不丢失
- 事件总线消费者用 consumer group，重启后从上次 offset 继续，不丢事件

---

## 10. 契约校验与测试

### 10.1 契约测试

- proto 仓 CI 跑 buf lint + buf breaking，阻止不兼容变更
- 事件 schema 用 JSON Schema 校验，生产方发事件前自校验，消费方收到后校验
- 提供契约测试套件：每个生产方对自己发的事件、每个消费方对自己解析的事件做契约测试（Pact 风格）

### 10.2 联调环境

- 提供一个 kind 集群的一键拉起脚本，把九个服务 + 基础设施起齐，供端到端联调
- 提供"假演练"夹具：一个最简单的目标应用 + 写死的场景，跑通全链路作为冒烟测试

### 10.3 契约变更流程

```
1. 提出变更（新事件/新字段/改接口）
2. 在 sre-gym-proto 仓提 PR，CI 跑兼容性检查
3. 全体服务负责人评审（破坏性变更必须）
4. 合入后各依赖方同步更新
5. 本文档同步更新版本
```

---

## 附录：契约速查表

| 契约项 | 权威位置 |
|--------|---------|
| 标识符格式 | 本文档 §1 |
| 事件全集 | 本文档 §2.3 + proto 仓 events/ |
| 接口定义 | sre-gym-proto 仓 |
| 公共类型 | proto 仓 common/ |
| Namespace/标签 | 本文档 §4 |
| RBAC 边界 | 本文档 §5 |
| 错误码 | 本文档 §6 + proto 仓 common/errors.proto |
| 护栏责任 | 本文档 §8 |

---

*文档版本：v1.0（开发启动前定版）*
*维护：SRE 平台工程组 · 变更需全体评审*
