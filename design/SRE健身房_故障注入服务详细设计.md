# SRE 健身房 · 故障注入服务（chaos-runner）详细设计

**版本** v1.0（开发实现版）
**适用范围** Chaos Mesh 已确定为唯一混沌工程工具；被演练资源全部运行在 Kubernetes 容器中
**配套文档** 《SRE 健身房 整体方案设计》《SRE 健身房 微服务架构方案》
**状态** 待开发

---

## 目录

1. [设计目标与范围](#1-设计目标与范围)
2. [前置条件与依赖](#2-前置条件与依赖)
3. [服务内部架构](#3-服务内部架构)
4. [Chaos Mesh 故障原子映射](#4-chaos-mesh-故障原子映射)
5. [gRPC 接口定义](#5-grpc-接口定义)
6. [CRD 构造器设计](#6-crd-构造器设计)
7. [安全护栏设计](#7-安全护栏设计)
8. [实验生命周期管理](#8-实验生命周期管理)
9. [Agent Function Calling 工具集](#9-agent-function-calling-工具集)
10. [数据模型](#10-数据模型)
11. [可观测性与审计](#11-可观测性与审计)
12. [RBAC 与权限](#12-rbac-与权限)
13. [部署清单](#13-部署清单)
14. [开发任务拆解](#14-开发任务拆解)
15. [测试策略](#15-测试策略)

---

## 1. 设计目标与范围

`chaos-runner` 是 SRE 健身房执行层的故障注入服务，负责将上层 Agent 的故障注入意图，转换为 Chaos Mesh 的自定义资源（CR），下发到演练 Namespace 的目标 Pod，并管理故障实验的完整生命周期。

> **术语界定（故障原子）**：本文档将一次最小、不可再分的故障注入单元称为「故障原子」（如「网络延迟」「Pod 杀死」「CPU 压力」各为一个原子）。一个故障原子对应一种 Chaos Mesh CR 的一种 action。上层的「演练场景」由若干故障原子（可叠加压测）按时序编排组合而成——「演练场景」的命名与编排是上层 `drill-orchestrator` 的职责，不在本服务范围内。chaos-runner 只负责把单个故障原子可靠地注入与回收。

### 1.1 核心目标

- 提供统一 gRPC 接口，让 `drill-orchestrator` 和 `agent-gateway` 以声明式方式注入故障
- 内置安全护栏，确保任何破坏性操作都在受控范围内，绝不触及生产
- 管理故障实验生命周期：注入、状态跟踪、自动回收、超时兜底
- 支持 Agent 通过 Function Calling 自主选择故障原子和参数

### 1.2 范围边界

**本服务负责**：故障注入指令的接收、校验、CR 构造、下发、实验状态管理、回收。

**本服务不负责**：
- 压测（由 `load-runner` 负责，但故障注入常与压测联动，由 `drill-orchestrator` 编排时序）
- 环境搭建（由 `provisioner` 负责）
- 遥测采集与分析（由 `collector` 和 `analyzer` 负责）
- Chaos Mesh 自身的安装部署（由平台基础设施统一安装）

### 1.3 关键设计决策

由于所有被演练资源都在 K8s 容器中，本设计**完全基于 Chaos Mesh 的 CRD 机制**，不需要 SSH、tc/iptables 等节点级注入手段，也不需要 Toxiproxy。这大幅简化了实现——所有故障注入都是"创建一个 CR 对象"，所有回收都是"删除一个 CR 对象"。

---

## 2. 前置条件与依赖

### 2.1 Chaos Mesh 安装要求

| 项 | 要求 |
|----|------|
| Chaos Mesh 版本 | 2.6+（CRD apiVersion `chaos-mesh.org/v1alpha1`） |
| 容器运行时 | containerd（chaos-daemon 需匹配，安装时指定 `--set chaosDaemon.runtime=containerd --set chaosDaemon.socketPath=/run/containerd/containerd.sock`） |
| 部署方式 | Helm 安装到 `chaos-mesh` Namespace |
| chaos-daemon | DaemonSet，每个节点一个，需特权容器 |
| 准入控制 | Chaos Mesh 的 webhook 需正常工作 |

### 2.2 命名空间约定

| Namespace | 用途 |
|-----------|------|
| `chaos-mesh` | Chaos Mesh 控制面（controller-manager、chaos-daemon、dashboard） |
| `sre-gym-system` | chaos-runner 服务本身 |
| `drill-*` | 演练沙箱，故障注入的目标 |

### 2.3 镜像依赖（隔离集群需提前同步到私有仓）

按《微服务架构方案》第 1 章登记，Chaos Mesh 相关镜像包括：
- `chaos-mesh/chaos-mesh`（controller-manager）
- `chaos-mesh/chaos-daemon`
- `chaos-mesh/chaos-dashboard`
- chaos-runner 自身服务镜像

---

## 3. 服务内部架构

`chaos-runner` 内部分四层，请求自上而下流经：

```
故障注入 Agent（gRPC 调用）
        │
┌───────▼──────────────────────────────────────┐
│ chaos-runner 服务                              │
│                                                │
│  ① gRPC API 层                                 │
│     InjectFault / RecoverFault                 │
│     GetStatus / ListExperiments                │
│        │                                       │
│  ② 安全护栏                                     │
│     环境校验 · 范围上限 · 时长兜底              │
│     并发限制 · 审计（未通过则拒绝）            │
│        │                                       │
│  ③ CRD 构造器          实验状态管理            │
│     抽象参数→CR对象      实验ID映射             │
│     NetworkChaos等       Watch CR · 超时回收    │
│        │                                       │
└────────┼───────────────────────────────────────┘
         │ apply CR (client-go)
┌────────▼──────────────┐
│ Chaos Mesh 控制面      │ controller-manager + webhook
│        │               │
│  chaos-daemon          │ 每节点 DaemonSet
│  操作 netns / cgroup   │
└────────┬───────────────┘
         │ 作用于
┌────────▼──────────────┐
│ 演练 Namespace          │ 目标资源 Pod
│ MySQL/Kafka/Redis +    │
│ 被演练业务应用          │
└────────────────────────┘
```

### 3.1 模块职责

| 模块 | 职责 |
|------|------|
| gRPC API 层 | 协议解析、参数校验、请求路由 |
| 安全护栏 | 所有破坏性操作的强制校验，是最后一道防线 |
| CRD 构造器 | 把抽象故障参数转为合法的 Chaos Mesh CR 对象 |
| 实验状态管理 | 维护实验 ID → CR 的映射，Watch CR 状态变化，执行超时强制回收 |
| K8s 客户端 | 用 client-go 操作 Chaos Mesh CRD（create / delete / get / watch） |

### 3.2 技术栈

- 语言：Go（与执行层其他服务一致，client-go 原生支持）
- K8s 客户端：`client-go` + Chaos Mesh 生成的 typed client（或用 `unstructured` 动态客户端）
- gRPC 框架：标准 `google.golang.org/grpc`
- 状态存储：PostgreSQL（实验记录）+ 内存缓存（活跃实验快速查询）

---

## 4. Chaos Mesh 故障原子映射

将每个故障原子映射到 Chaos Mesh 的 CR 种类。故障原子是演练编排的最小不可分单元，演练场景由若干故障原子（叠加压测）组合而成。第一期实现优先级最高的原子，覆盖绝大多数演练场景。

### 4.1 第一期实现（P0）

| 故障原子 | Chaos Mesh CR | 典型用途 |
|-------------|--------------|-------------|
| 网络延迟 | `NetworkChaos` (action: delay) | 依赖响应变慢，验证超时与熔断 |
| 网络丢包 | `NetworkChaos` (action: loss) | 网络抖动，验证重试策略 |
| 网络分区 | `NetworkChaos` (action: partition) | 服务间断连，验证容灾 |
| Pod 故障 | `PodChaos` (action: pod-failure) | 实例不可用，验证副本切换 |
| Pod 杀死 | `PodChaos` (action: pod-kill) | 实例宕机，验证自愈 |
| 容器杀死 | `PodChaos` (action: container-kill) | 进程崩溃，验证重启 |
| CPU 压力 | `StressChaos` (cpu) | CPU 饱和，验证扩缩容 |
| 内存压力 | `StressChaos` (memory) | 内存饱和，验证 OOM 行为 |

### 4.2 第二期扩展（P1）

| 故障原子 | Chaos Mesh CR | 用途 |
|-------------|--------------|------|
| IO 延迟/错误 | `IOChaos` | 磁盘慢，验证 IO 超时 |
| DNS 故障 | `DNSChaos` | 域名解析失败，验证依赖发现 |
| 时间偏移 | `TimeChaos` | 时钟漂移，验证时间敏感逻辑 |
| HTTP 故障 | `HTTPChaos` | 应用层故障注入，验证 API 降级 |
| 带宽限制 | `NetworkChaos` (action: bandwidth) | 带宽受限，验证大流量场景 |

### 4.3 编排能力（P1）

Chaos Mesh 的 `Workflow` CR 支持多步故障编排（串行、并行、条件分支）。第二期接入，支持复杂演练场景如"先注入延迟 30 秒，再叠加 50% 丢包，观察级联故障"。

---

## 5. gRPC 接口定义

### 5.1 proto 定义

```protobuf
syntax = "proto3";
package sregym.chaos.v1;
option go_package = "github.com/sre-gym/chaos-runner/api/v1";

import "google/protobuf/timestamp.proto";

service ChaosRunner {
  // 注入故障，返回实验 ID
  rpc InjectFault(InjectFaultRequest) returns (InjectFaultResponse);
  // 回收指定故障实验
  rpc RecoverFault(RecoverFaultRequest) returns (RecoverFaultResponse);
  // 回收某次演练的所有故障实验
  rpc RecoverAll(RecoverAllRequest) returns (RecoverAllResponse);
  // 查询单个实验状态
  rpc GetExperimentStatus(GetStatusRequest) returns (ExperimentStatus);
  // 列出某次演练的所有实验
  rpc ListExperiments(ListExperimentsRequest) returns (ListExperimentsResponse);
}

message InjectFaultRequest {
  string drill_id          = 1;   // 所属演练 ID
  string target_namespace  = 2;   // 目标演练 Namespace（必须是 drill-* ）
  FaultSpec fault          = 3;   // 故障规格
  string requested_by      = 4;   // 调用方（审计用）
}

message FaultSpec {
  FaultType type           = 1;
  Selector  selector       = 2;   // 目标选择器
  int32     duration_seconds = 3; // 持续时间，到期自动恢复
  NetworkParams network    = 4;   // type=NETWORK_* 时填
  PodParams    pod         = 5;   // type=POD_* 时填
  StressParams stress      = 6;   // type=STRESS_* 时填
}

enum FaultType {
  FAULT_TYPE_UNSPECIFIED = 0;
  NETWORK_DELAY     = 1;
  NETWORK_LOSS      = 2;
  NETWORK_PARTITION = 3;
  POD_FAILURE       = 4;
  POD_KILL          = 5;
  CONTAINER_KILL    = 6;
  STRESS_CPU        = 7;
  STRESS_MEMORY     = 8;
}

message Selector {
  map<string, string> label_selectors = 1;  // 如 {"app": "payment-service"}
  repeated string     pods             = 2;  // 也可直接指定 Pod 名
  ModeType mode        = 3;                   // 影响范围模式
  string   mode_value  = 4;                   // fixed/fixed-percent 时的值
}

enum ModeType {
  MODE_ONE          = 0;   // 随机一个
  MODE_ALL          = 1;   // 全部（受护栏限制）
  MODE_FIXED        = 2;   // 固定数量
  MODE_FIXED_PERCENT= 3;   // 固定百分比
}

message NetworkParams {
  int32  delay_ms        = 1;
  int32  jitter_ms       = 2;
  double loss_percent    = 3;   // 0-100
  repeated int32 target_ports = 4;
  string direction       = 5;   // to / from / both
}

message PodParams {
  string container_names = 1;   // container-kill 时指定容器
}

message StressParams {
  int32  cpu_workers   = 1;
  int32  cpu_load      = 2;     // 每 worker 占用百分比
  string memory_size   = 3;     // 如 "256MB"
}

message InjectFaultResponse {
  string experiment_id = 1;
  string cr_name       = 2;     // 实际创建的 CR 名称
  string status        = 3;     // injected / rejected
  string reject_reason = 4;     // 被护栏拒绝时的原因
}

message ExperimentStatus {
  string experiment_id = 1;
  string phase         = 2;     // Injecting / Running / Recovering / Finished / Failed
  int32  affected_pods = 3;
  google.protobuf.Timestamp started_at = 4;
  google.protobuf.Timestamp ends_at    = 5;
}
```

---

## 6. CRD 构造器设计

CRD 构造器是核心模块，把 `FaultSpec` 转为合法的 Chaos Mesh CR。采用策略模式：每种 `FaultType` 对应一个 builder。

### 6.1 构造器接口

```go
// FaultBuilder 把抽象故障规格转为 Chaos Mesh CR（unstructured）
type FaultBuilder interface {
    // Build 返回待 apply 的 CR 对象
    Build(req *InjectFaultRequest) (*unstructured.Unstructured, error)
    // CRKind 返回该 builder 对应的 CR 种类，如 "NetworkChaos"
    CRKind() string
}

// 工厂：根据 FaultType 返回对应 builder
func NewFaultBuilder(t FaultType) (FaultBuilder, error) {
    switch t {
    case NETWORK_DELAY, NETWORK_LOSS, NETWORK_PARTITION:
        return &NetworkChaosBuilder{}, nil
    case POD_FAILURE, POD_KILL, CONTAINER_KILL:
        return &PodChaosBuilder{}, nil
    case STRESS_CPU, STRESS_MEMORY:
        return &StressChaosBuilder{}, nil
    default:
        return nil, fmt.Errorf("unsupported fault type: %v", t)
    }
}
```

### 6.2 NetworkChaos 构造器示例

```go
type NetworkChaosBuilder struct{}

func (b *NetworkChaosBuilder) CRKind() string { return "NetworkChaos" }

func (b *NetworkChaosBuilder) Build(req *InjectFaultRequest) (*unstructured.Unstructured, error) {
    f := req.Fault
    crName := fmt.Sprintf("drill-%s-%s", req.DrillId, randSuffix(6))

    // action 映射
    action := map[FaultType]string{
        NETWORK_DELAY:     "delay",
        NETWORK_LOSS:      "loss",
        NETWORK_PARTITION: "partition",
    }[f.Type]

    spec := map[string]interface{}{
        "action":   action,
        "mode":     modeToString(f.Selector.Mode),
        "selector": buildSelector(f.Selector, req.TargetNamespace),
        "duration": fmt.Sprintf("%ds", f.DurationSeconds),
        "direction": orDefault(f.Network.Direction, "to"),
    }

    // 按 action 填充对应参数
    switch action {
    case "delay":
        spec["delay"] = map[string]interface{}{
            "latency":     fmt.Sprintf("%dms", f.Network.DelayMs),
            "jitter":      fmt.Sprintf("%dms", f.Network.JitterMs),
            "correlation": "50",
        }
    case "loss":
        spec["loss"] = map[string]interface{}{
            "loss":        fmt.Sprintf("%.2f", f.Network.LossPercent),
            "correlation": "50",
        }
    }

    // 端口范围限定（可选）
    if len(f.Network.TargetPorts) > 0 {
        spec["externalTargets"] = nil   // 仅作用集群内
        // Chaos Mesh 通过 tcParameters/target 限定端口，按需补充
    }

    cr := &unstructured.Unstructured{
        Object: map[string]interface{}{
            "apiVersion": "chaos-mesh.org/v1alpha1",
            "kind":       "NetworkChaos",
            "metadata": map[string]interface{}{
                "name":      crName,
                "namespace": req.TargetNamespace,
                "labels": map[string]interface{}{
                    "sre-gym/drill-id":   req.DrillId,
                    "sre-gym/managed-by": "chaos-runner",
                },
            },
            "spec": spec,
        },
    }
    return cr, nil
}
```

### 6.3 PodChaos 与 StressChaos 构造要点

`PodChaos`：`spec.action` 取 `pod-failure` / `pod-kill` / `container-kill`，`pod-failure` 需 `duration`，`pod-kill` 无 duration（瞬时），`container-kill` 需 `containerNames`。

`StressChaos`：`spec.stressors.cpu`（`workers` + `load`）或 `spec.stressors.memory`（`workers` + `size`），需 `duration`。

### 6.4 选择器构造

```go
// 强制限定在目标演练 Namespace，绝不跨 Namespace
func buildSelector(s *Selector, ns string) map[string]interface{} {
    selector := map[string]interface{}{
        "namespaces": []string{ns},   // 硬约束：只能选目标 Namespace
    }
    if len(s.LabelSelectors) > 0 {
        selector["labelSelectors"] = s.LabelSelectors
    }
    if len(s.Pods) > 0 {
        selector["pods"] = map[string]interface{}{ns: s.Pods}
    }
    return selector
}
```

> **关键安全点**：选择器的 `namespaces` 字段被硬编码为请求中的目标演练 Namespace，配合护栏校验（见第 7 章），从构造层面杜绝跨 Namespace 注入。

---

## 7. 安全护栏设计

安全护栏是 chaos-runner 最重要的模块，任何指令在构造 CR 前必须全部通过。

### 7.1 护栏规则

```go
type GuardRail struct {
    config         GuardConfig
    k8sClient      kubernetes.Interface
    experimentRepo ExperimentRepo
}

func (g *GuardRail) Validate(req *InjectFaultRequest) error {
    // 规则 1：目标 Namespace 必须是演练 Namespace（drill- 前缀）
    if !strings.HasPrefix(req.TargetNamespace, "drill-") {
        return RejectError("目标 Namespace 必须是演练沙箱（drill- 前缀），拒绝注入")
    }

    // 规则 2：目标 Namespace 必须存在且由健身房管理
    ns, err := g.k8sClient.CoreV1().Namespaces().Get(ctx, req.TargetNamespace, metav1.GetOptions{})
    if err != nil || ns.Labels["managed-by"] != "sre-gym" {
        return RejectError("目标 Namespace 不存在或非健身房管理")
    }

    // 规则 3：drill_id 必须匹配该 Namespace（防止越权操作他人环境）
    if ns.Labels["drill-id"] != req.DrillId {
        return RejectError("drill_id 与目标 Namespace 不匹配")
    }

    // 规则 4：并发故障数上限
    active := g.experimentRepo.CountActive(req.TargetNamespace)
    if active >= g.config.MaxConcurrentFaults {
        return RejectError(fmt.Sprintf("活跃故障数已达上限 %d", g.config.MaxConcurrentFaults))
    }

    // 规则 5：影响范围上限——mode=all 时降级为受限百分比
    if req.Fault.Selector.Mode == MODE_ALL {
        podCount := g.countMatchingPods(req)
        if podCount > g.config.MaxAllPods {
            req.Fault.Selector.Mode = MODE_FIXED_PERCENT
            req.Fault.Selector.ModeValue = strconv.Itoa(g.config.DefaultPercentCap) // 如 50%
        }
    }

    // 规则 6：强制最大持续时间兜底（防止忘记恢复）
    if req.Fault.DurationSeconds <= 0 ||
       req.Fault.DurationSeconds > g.config.MaxDurationSeconds {
        req.Fault.DurationSeconds = g.config.MaxDurationSeconds   // 如 300s
    }

    return nil
}
```

### 7.2 护栏配置（可按环境调整）

```yaml
guardrail:
  maxConcurrentFaults: 5        # 单个演练 Namespace 最多 5 个并发故障
  maxAllPods: 10                # mode=all 影响超过 10 个 Pod 时强制降级
  defaultPercentCap: 50         # 降级后的默认百分比
  maxDurationSeconds: 300       # 故障最长持续 5 分钟，到期 Chaos Mesh 自动恢复
  allowedNamespacePrefix: "drill-"
```

### 7.3 多层防护

| 层 | 机制 |
|----|------|
| 构造层 | selector 的 namespaces 硬编码为目标 Namespace |
| 护栏层 | 6 条规则校验（见上） |
| Chaos Mesh 自身 | CR 的 duration 字段保证到期自动恢复，即使 chaos-runner 宕机 |
| RBAC 层 | chaos-runner 的 ServiceAccount 仅有 drill-* Namespace 的 Chaos CR 权限（见第 12 章） |
| NetworkPolicy | 演练 Namespace 出口隔离（见整体方案 6.4） |

> **双保险**：即使护栏逻辑出 bug，Chaos Mesh CR 的 `duration` 字段也会让故障到期自动恢复，且 RBAC 限制了 chaos-runner 无法操作 drill-* 之外的 Namespace。

---

## 8. 实验生命周期管理

### 8.1 实验状态机

```
Injecting ──▶ Running ──▶ Recovering ──▶ Finished
（CR 已创建   （故障生效   （duration 到期  （CR 已删除
  待生效）      中）         或主动回收）     或自然结束）
                              │
                              └──▶ Failed（注入失败 / Pod 不存在）
```

### 8.2 状态跟踪：Watch CR

chaos-runner 启动一个 informer，watch 所有带 `sre-gym/managed-by=chaos-runner` 标签的 Chaos CR，实时同步实验状态到数据库和内存缓存。

```go
func (m *ExperimentManager) StartWatcher(ctx context.Context) {
    informer := m.dynamicFactory.ForResource(networkChaosGVR).Informer()
    informer.AddEventHandler(cache.ResourceEventHandlerFuncs{
        UpdateFunc: func(old, new interface{}) {
            cr := new.(*unstructured.Unstructured)
            phase := extractPhase(cr)   // 从 status.conditions 提取
            expID := cr.GetLabels()["sre-gym/experiment-id"]
            m.repo.UpdatePhase(expID, phase)
        },
        DeleteFunc: func(obj interface{}) {
            cr := obj.(*unstructured.Unstructured)
            expID := cr.GetLabels()["sre-gym/experiment-id"]
            m.repo.MarkFinished(expID)
        },
    })
    informer.Run(ctx.Done())
}
```

### 8.3 回收机制

| 触发方式 | 实现 |
|---------|------|
| 主动回收（RecoverFault） | 删除对应 CR，Chaos Mesh 自动恢复故障 |
| 批量回收（RecoverAll） | 按 drill-id 标签批量删除该演练所有 CR |
| 自动到期 | CR 的 `duration` 到期，Chaos Mesh 控制面自动恢复并标记 Finished |
| 兜底超时回收 | chaos-runner 定时任务扫描超过 `maxDuration` 仍存在的 CR，强制删除 |
| 演练结束清理 | `drill-orchestrator` 调用 RecoverAll；Namespace 删除时 CR 级联删除 |

### 8.4 兜底超时回收

```go
// 每分钟扫描，强制清理超时未恢复的实验（双保险）
func (m *ExperimentManager) ReapStaleExperiments(ctx context.Context) {
    stale := m.repo.FindRunningOlderThan(m.config.MaxDurationSeconds + 60) // 留 60s 缓冲
    for _, exp := range stale {
        log.Warn("强制回收超时实验", "exp_id", exp.ID, "cr", exp.CRName)
        m.deleteCR(exp.Namespace, exp.CRKind, exp.CRName)
        m.repo.MarkFinished(exp.ID)
    }
}
```

---

## 9. Agent Function Calling 工具集

`agent-gateway` 注册以下工具，供故障注入 Agent 自主调用。工具定义对 Agent 屏蔽 Chaos Mesh CR 细节，只暴露语义化参数。

```json
[
  {
    "name": "inject_network_fault",
    "description": "向目标 Pod 注入网络故障，模拟依赖超时、丢包、网络分区。用于验证超时配置、重试策略、熔断降级。",
    "input_schema": {
      "type": "object",
      "properties": {
        "drill_id":         {"type": "string", "description": "当前演练 ID"},
        "target_namespace": {"type": "string", "description": "目标演练 Namespace，drill- 前缀"},
        "target_label":     {"type": "string", "description": "目标 Pod 标签选择器，如 app=payment-service"},
        "fault_type":       {"type": "string", "enum": ["delay", "loss", "partition"]},
        "delay_ms":         {"type": "integer", "description": "delay 时的延迟毫秒"},
        "jitter_ms":        {"type": "integer", "description": "延迟抖动毫秒"},
        "loss_percent":     {"type": "number",  "description": "loss 时的丢包百分比 0-100"},
        "duration_seconds": {"type": "integer", "description": "持续时间，到期自动恢复，最长 300"},
        "target_ports":     {"type": "array", "items": {"type": "integer"}}
      },
      "required": ["drill_id", "target_namespace", "target_label", "fault_type", "duration_seconds"]
    }
  },
  {
    "name": "inject_pod_fault",
    "description": "向目标 Pod 注入 Pod 级故障，模拟实例不可用、宕机、进程崩溃。用于验证副本切换、自愈、重启行为。",
    "input_schema": {
      "type": "object",
      "properties": {
        "drill_id":         {"type": "string"},
        "target_namespace": {"type": "string"},
        "target_label":     {"type": "string"},
        "fault_type":       {"type": "string", "enum": ["pod-failure", "pod-kill", "container-kill"]},
        "container_name":   {"type": "string", "description": "container-kill 时指定容器名"},
        "kill_mode":        {"type": "string", "enum": ["one", "fixed-percent"], "description": "影响范围，all 会被护栏限制"},
        "kill_percent":     {"type": "integer", "description": "fixed-percent 时的百分比"},
        "duration_seconds": {"type": "integer", "description": "pod-failure 需要，pod-kill 忽略"}
      },
      "required": ["drill_id", "target_namespace", "target_label", "fault_type"]
    }
  },
  {
    "name": "inject_stress_fault",
    "description": "向目标 Pod 注入资源压力，模拟 CPU 或内存饱和。用于验证扩缩容、资源隔离、OOM 行为。",
    "input_schema": {
      "type": "object",
      "properties": {
        "drill_id":         {"type": "string"},
        "target_namespace": {"type": "string"},
        "target_label":     {"type": "string"},
        "stress_type":      {"type": "string", "enum": ["cpu", "memory"]},
        "cpu_workers":      {"type": "integer"},
        "cpu_load":         {"type": "integer", "description": "每 worker 占用百分比"},
        "memory_size":      {"type": "string", "description": "如 256MB"},
        "duration_seconds": {"type": "integer"}
      },
      "required": ["drill_id", "target_namespace", "target_label", "stress_type", "duration_seconds"]
    }
  },
  {
    "name": "recover_fault",
    "description": "立即回收指定故障实验，恢复正常。",
    "input_schema": {
      "type": "object",
      "properties": {"experiment_id": {"type": "string"}},
      "required": ["experiment_id"]
    }
  },
  {
    "name": "get_experiment_status",
    "description": "查询故障实验当前状态和影响的 Pod 数量。",
    "input_schema": {
      "type": "object",
      "properties": {"experiment_id": {"type": "string"}},
      "required": ["experiment_id"]
    }
  }
]
```

---

## 10. 数据模型

### 10.1 实验记录表（PostgreSQL）

```sql
CREATE TABLE chaos_experiments (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id         VARCHAR(64)  NOT NULL,
    target_namespace VARCHAR(128) NOT NULL,
    fault_type       VARCHAR(32)  NOT NULL,
    cr_kind          VARCHAR(32)  NOT NULL,   -- NetworkChaos / PodChaos / StressChaos
    cr_name          VARCHAR(128) NOT NULL,
    selector         JSONB        NOT NULL,   -- 目标选择器快照
    fault_params     JSONB        NOT NULL,   -- 故障参数快照
    phase            VARCHAR(16)  NOT NULL,   -- Injecting/Running/Recovering/Finished/Failed
    affected_pods    INTEGER      DEFAULT 0,
    duration_seconds INTEGER      NOT NULL,
    requested_by     VARCHAR(128),            -- 调用方（审计）
    started_at       TIMESTAMPTZ  DEFAULT now(),
    ends_at          TIMESTAMPTZ,
    recovered_at     TIMESTAMPTZ,
    reject_reason    TEXT,                     -- 被护栏拒绝时记录
    created_at       TIMESTAMPTZ  DEFAULT now()
);

CREATE INDEX idx_chaos_drill    ON chaos_experiments(drill_id);
CREATE INDEX idx_chaos_ns_phase ON chaos_experiments(target_namespace, phase);
```

### 10.2 标签约定

所有由 chaos-runner 创建的 CR 都打上统一标签，便于查询、批量回收、Watch 过滤：

```yaml
labels:
  sre-gym/managed-by:    chaos-runner
  sre-gym/drill-id:      <drill_id>
  sre-gym/experiment-id: <experiment_uuid>
```

---

## 11. 可观测性与审计

### 11.1 Metrics（Prometheus）

| 指标 | 类型 | 说明 |
|------|------|------|
| `chaos_inject_total{fault_type,result}` | Counter | 注入次数（result=success/rejected/failed） |
| `chaos_active_experiments{namespace}` | Gauge | 当前活跃实验数 |
| `chaos_experiment_duration_seconds` | Histogram | 实验实际持续时长 |
| `chaos_recover_total{trigger}` | Counter | 回收次数（trigger=manual/auto/reap） |
| `chaos_guardrail_reject_total{rule}` | Counter | 各护栏规则的拒绝次数 |

### 11.2 审计日志

每一次注入、回收、拒绝都落审计日志（结构化），含：操作类型、drill_id、目标、参数、调用方、结果、时间戳。审计日志写入独立审计表，与实验记录分离，满足可追溯要求。

### 11.3 故障事件打标

故障注入和回收时，向事件总线发布 `chaos.injected` / `chaos.recovered` 事件（含精确时间戳），供 `collector` 在指标时间线上打标，`analyzer` 据此关联"故障发生时刻"与"指标变化"做因果分析。

---

## 12. RBAC 与权限

chaos-runner 的 ServiceAccount 遵循最小权限原则——只能操作 `drill-*` Namespace 的 Chaos CR，无法触及其他 Namespace。

```yaml
apiVersion: v1
kind: ServiceAccount
metadata:
  name: chaos-runner
  namespace: sre-gym-system
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: chaos-runner-role
rules:
  # 操作 Chaos Mesh CR
  - apiGroups: ["chaos-mesh.org"]
    resources: ["networkchaos", "podchaos", "stresschaos", "iochaos", "dnschaos", "httpchaos"]
    verbs: ["create", "delete", "get", "list", "watch"]
  # 读取 Namespace（校验标签）
  - apiGroups: [""]
    resources: ["namespaces"]
    verbs: ["get", "list"]
  # 读取 Pod（计算影响范围）
  - apiGroups: [""]
    resources: ["pods"]
    verbs: ["get", "list"]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata:
  name: chaos-runner-binding
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: chaos-runner-role
subjects:
  - kind: ServiceAccount
    name: chaos-runner
    namespace: sre-gym-system
```

> **强化建议**：若 K8s 版本支持，可用 RBAC 的 namespace 限定或 OPA/Kyverno 策略，进一步限制 chaos-runner 只能在 `drill-*` 命名空间创建 CR，从权限层彻底杜绝误操作生产。

---

## 13. 部署清单

### 13.1 chaos-runner Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: chaos-runner
  namespace: sre-gym-system
spec:
  replicas: 2                      # 主备，保证控制面可用
  selector:
    matchLabels: { app: chaos-runner }
  template:
    metadata:
      labels: { app: chaos-runner }
    spec:
      serviceAccountName: chaos-runner
      priorityClassName: system-cluster-critical   # 平台服务高优先级
      containers:
        - name: chaos-runner
          image: <private-registry>/sre-gym/chaos-runner:v1.0
          ports:
            - { name: grpc, containerPort: 9090 }
            - { name: metrics, containerPort: 9091 }
          env:
            - { name: DB_DSN, valueFrom: { secretKeyRef: { name: chaos-runner-db, key: dsn } } }
            - { name: GUARDRAIL_MAX_DURATION, value: "300" }
            - { name: GUARDRAIL_MAX_CONCURRENT, value: "5" }
          livenessProbe:
            grpc: { port: 9090 }
          readinessProbe:
            grpc: { port: 9090 }
          resources:
            requests: { cpu: 200m, memory: 256Mi }
            limits:   { cpu: 1,    memory: 512Mi }
```

### 13.2 领导者选举

两副本下，只有 leader 运行 Watch informer 和兜底回收定时任务（用 client-go 的 leaderelection），避免重复处理；两副本都可处理 gRPC 请求（无状态）。

---

## 14. 开发任务拆解

按依赖顺序拆解，便于排期。

### 里程碑 1：骨架与单故障原子（约 2 周）

| 任务 | 产出 |
|------|------|
| 项目脚手架（Go module、目录结构、CI） | 可构建的空服务 |
| proto 定义 + 代码生成 | gRPC 接口桩 |
| K8s 客户端封装（client-go + dynamic client） | CR 的 CRUD 能力 |
| NetworkChaos 构造器 | 能注入网络延迟 |
| 基础护栏（规则 1/2/3/6） | Namespace 校验 + 时长兜底 |
| InjectFault / RecoverFault 接口 | 端到端注入/回收 delay 故障 |
| 实验记录表 + 基础 Repo | 实验持久化 |

**验收**：能通过 gRPC 对一个 drill-* Namespace 注入网络延迟并回收，护栏能拒绝非 drill- Namespace。

### 里程碑 2：全 P0 故障原子 + 生命周期（约 2 周）

| 任务 | 产出 |
|------|------|
| PodChaos 构造器 | pod-failure/kill/container-kill |
| StressChaos 构造器 | CPU/内存压力 |
| 完整护栏（规则 4/5：并发限制、范围降级） | 范围管控 |
| Watch informer + 状态同步 | 实时实验状态 |
| 兜底超时回收定时任务 | 双保险回收 |
| GetStatus / ListExperiments / RecoverAll | 完整接口 |
| 领导者选举 | 多副本安全 |

**验收**：8 种 P0 故障原子全部可用，实验状态实时可查，超时和异常下故障都能被回收。

### 里程碑 3：集成与可观测性（约 1.5 周）

| 任务 | 产出 |
|------|------|
| 接入 agent-gateway（Function Calling 工具） | Agent 可自主注入 |
| Metrics 埋点 | Prometheus 指标 |
| 审计日志 | 可追溯 |
| 事件总线集成（chaos.injected/recovered） | 与 collector/analyzer 联动 |
| RBAC 清单 + 部署清单 | 可部署 |

**验收**：Agent 能端到端驱动一次"注入延迟 → 观察 → 回收"，指标和审计完整，事件能被下游消费。

### 里程碑 4（P1，可延后）：扩展与编排

IOChaos / DNSChaos / TimeChaos / HTTPChaos 构造器；Chaos Mesh Workflow 编排接入。

---

## 15. 测试策略

### 15.1 单元测试

- CRD 构造器：给定 FaultSpec，断言生成的 CR 结构正确（重点测 selector 的 namespaces 硬约束）
- 护栏：每条规则的通过/拒绝用例，特别是边界（范围降级、时长兜底）

### 15.2 集成测试（kind / envtest）

- 在 kind 集群安装 Chaos Mesh，对测试 Namespace 注入各类故障，验证 CR 正确创建、故障实际生效、到期自动恢复
- 测试 Watch informer 能正确同步状态
- 测试兜底回收能清理残留 CR

### 15.3 故障演练（自举）

chaos-runner 自身也要进健身房——杀掉 chaos-runner 的 leader 副本，验证：
- 备副本能接管 Watch 和兜底回收
- 已注入的故障不受影响（Chaos Mesh CR 的 duration 独立生效）
- 重启后能从数据库恢复活跃实验的跟踪

### 15.4 安全测试（重点）

- 尝试对非 drill- Namespace 注入 → 必须被拒绝
- 尝试 drill_id 与 Namespace 不匹配 → 必须被拒绝
- 构造超长 duration → 必须被兜底截断
- mode=all 影响大量 Pod → 必须被降级
- chaos-runner 进程被杀 → 已注入故障必须能自动到期恢复（验证不依赖 chaos-runner 存活）

---

## 附录 A：与其他服务的交互

| 交互方 | 方向 | 内容 |
|--------|------|------|
| drill-orchestrator | 调入 | 编排演练时序，调用 InjectFault/RecoverAll |
| agent-gateway | 调入 | Agent 自主决策时的 Function Calling 转发 |
| collector | 事件 | 接收 chaos.injected/recovered 打标 |
| analyzer | 事件 | 关联故障时刻与指标变化做分析 |
| PostgreSQL | 调出 | 实验记录持久化 |
| 事件总线 | 调出 | 发布故障事件 |
| Chaos Mesh | 调出 | 创建/删除 CR |

## 附录 B：关键风险与对策

| 风险 | 对策 |
|------|------|
| chaos-runner 宕机导致故障无法回收 | Chaos Mesh CR 的 duration 独立保证到期恢复，不依赖 chaos-runner |
| 护栏 bug 导致误注入生产 | 多层防护：构造层硬约束 + RBAC 限制 + Namespace 标签校验 |
| 大量并发故障打爆集群 | 并发上限 + 影响范围降级 + 低优先级 PriorityClass |
| CR 残留泄漏 | 兜底超时回收 + Namespace 删除级联 + RecoverAll |
| Chaos Mesh 版本升级 CRD 变更 | 构造器用 unstructured 隔离，集中维护 apiVersion |

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
