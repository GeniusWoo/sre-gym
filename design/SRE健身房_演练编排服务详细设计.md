# SRE 健身房 · 演练编排服务（drill-orchestrator）详细设计

**版本** v1.0（开发实现版）
**配套文档** 《整体方案设计》《微服务架构方案》《故障注入服务详细设计》《压测执行服务详细设计》
**状态** 待开发

---

## 目录

1. [设计目标与范围](#1-设计目标与范围)
2. [核心概念：演练场景](#2-核心概念演练场景)
3. [三种触发模式](#3-三种触发模式)
4. [编排状态机](#4-编排状态机)
5. [演练场景自动生成](#5-演练场景自动生成)
6. [审批策略（可开可关）](#6-审批策略可开可关)
7. [定时演练调度](#7-定时演练调度)
8. [执行编排：压测与故障原子时序](#8-执行编排压测与故障原子时序)
9. [gRPC 接口与事件](#9-grpc-接口与事件)
10. [数据模型](#10-数据模型)
11. [可观测性与审计](#11-可观测性与审计)
12. [部署](#12-部署)
13. [开发任务拆解](#13-开发任务拆解)
14. [测试策略](#14-测试策略)

---

## 1. 设计目标与范围

`drill-orchestrator` 是 SRE 健身房编排层（控制面）的核心，负责演练的全生命周期编排：从触发、场景生成、审批，到协调下游执行服务（provisioner / load-runner / chaos-runner）按时序执行，再到触发分析、归档知识库。

### 1.1 核心目标

- 支持三种触发模式：手动、定时（cron）、事件（如发布后自动演练）
- 由 Agent 自动生成演练场景，无需人工编写编排脚本
- 审批节点可配置：可要求人工审批，也可开自动放行（全自动演练）
- 以有状态工作流编排压测与故障原子的时序，支持中断恢复
- 演练完成后触发分析并把结果沉淀到知识库

### 1.2 范围边界

**本服务负责**：触发管理、场景生成调度、审批流、工作流编排、下游服务协调、知识库沉淀。

**本服务不负责**：故障注入执行（chaos-runner）、压测执行（load-runner）、环境搭建（provisioner）、分析诊断（analyzer / java-analyzer）。orchestrator 只发指令、管时序、收结果。

---

## 2. 核心概念：演练场景

「演练场景」是 orchestrator 的一等公民，是上层用户/Agent 关心的单元，由若干「故障原子」（chaos-runner 的最小注入单元）与压测动作按时序编排而成。

### 2.1 场景定义结构

```yaml
DrillScenario:
  id: scene-payment-degrade-001
  name: 支付依赖变慢时订单链路降级验证
  target_service: order-service
  hypothesis: 支付服务响应变慢时，订单服务应在 3s 内熔断并返回兜底，不放大下游流量
  steps:                              # 按时序编排的步骤
    - order: 1
      type: load                      # 压测动作
      action: start_load_test
      params: { target_tps: 500, ramp_up_seconds: 60, duration_seconds: 600 }
    - order: 2
      type: wait
      params: { seconds: 60 }         # 等基线稳定
    - order: 3
      type: fault_atom                # 故障原子
      action: inject_network_fault
      params: { target_label: "app=payment-service", fault_type: delay, delay_ms: 3500, duration_seconds: 120 }
    - order: 4
      type: observe
      params: { duration_seconds: 120 }   # 观察窗口
    - order: 5
      type: fault_atom
      action: recover_fault            # 主动恢复（也可靠 duration 自动恢复）
  success_criteria:
    - metric: order_service_circuit_breaker_triggered
      expect: true
    - metric: payment_service_traffic_amplification
      expect: "< 1.2"
  risk_level: medium
```

### 2.2 场景与故障原子、压测的关系

```
演练场景（DrillScenario）
  = 步骤序列 steps[]
      ├─ load 步骤      → 调 load-runner
      ├─ fault_atom 步骤 → 调 chaos-runner（注入/回收一个故障原子）
      ├─ wait 步骤      → 时序等待
      └─ observe 步骤   → 观察窗口（收集指标）
```

场景是编排单元；故障原子是 chaos-runner 的执行单元；压测是 load-runner 的执行单元。orchestrator 按 `steps[].order` 驱动时序。

---

## 3. 三种触发模式

| 模式 | 触发源 | 典型用途 | 是否默认需审批 |
|------|--------|---------|---------------|
| 手动 | 用户在控制台发起 | 临时验证、调试 | 按团队策略 |
| 定时 | cron 调度 | 周期性回归演练（如每周巡检） | 通常自动放行 |
| 事件 | 事件总线（如发布完成） | 发布后自动演练，回归验证 | 通常自动放行 |

三种模式最终都汇入同一条编排主流程（场景生成 → 审批 → 执行 → 分析），只是入口和审批默认策略不同。

### 3.1 事件触发示例

订阅 CI/CD 的 `deploy.completed` 事件，发布后自动对该服务发起一次回归演练：

```
deploy.completed { service: order-service, version: v2.3 }
        → orchestrator 订阅
        → 按该服务绑定的场景模板自动发起演练
        → 全自动执行（审批策略=auto）
        → 结果异常则告警 + 阻断发布（可选）
```

---

## 4. 编排状态机

基于 Temporal（或 LangGraph）实现有状态工作流，支持持久化、中断恢复、人工节点。

### 4.1 状态流转

```
Triggered ──▶ GeneratingScenario ──▶ PendingApproval ──┬─▶ Approved ──▶ Provisioning
（已触发）     （生成场景中）          （等待审批）       │              （环境准备）
                                          │ auto       │ reject              │
                                          └────────────┤                    ▼
                                                       ▼                  Executing
                                                   Rejected              （执行步骤序列）
                                                                              │
                                  Archived ◀── Analyzing ◀── Finished ◀───────┘
                                 （归档知识库）  （分析中）   （执行完成）
                                                                              │ 异常
                                                                              ▼
                                                                          Aborted（熔断/失败）
```

### 4.2 关键节点说明

| 状态 | 动作 |
|------|------|
| GeneratingScenario | 调 agent-gateway，Agent 自动生成场景定义 |
| PendingApproval | 若审批策略=manual，暂停等待；=auto 直接放行 |
| Provisioning | 调 env-manager 准备演练环境（复用或新建） |
| Executing | 按 scenario.steps 顺序驱动 load-runner / chaos-runner |
| Analyzing | 发事件触发 analyzer + java-analyzer |
| Archived | 报告与场景沉淀知识库 |
| Aborted | 任一步骤熔断/失败，回收所有故障原子和压测，清理 |

### 4.3 中断恢复

工作流状态持久化到 Temporal/数据库，orchestrator 重启后可从中断点恢复。长流程（如 observe 窗口、审批等待）期间不占用计算资源。

---

## 5. 演练场景自动生成

这是「Agent 自动生成流程」的落地。orchestrator 调 agent-gateway，由规划 Agent 生成场景定义。

### 5.1 生成流程

```
1. 输入：目标服务 + 触发上下文（手动指定 / 发布信息 / 定时任务绑定）
2. orchestrator 调 env-manager / 服务注册中心，拉取目标服务拓扑（依赖的中间件、上下游）
3. orchestrator 查知识库，检索该服务历史演练记录与已发现问题
4. 调 agent-gateway，规划 Agent 基于拓扑+历史生成 N 个候选场景
5. 场景定义结构化校验（步骤合法、故障原子参数在护栏范围内）
6. 进入审批节点
```

### 5.2 规划 Agent 提示要点

```
系统提示（规划 Agent）：
你是资深 SRE 专家。给定服务拓扑和历史演练记录，生成演练场景。
每个场景必须包含：
- name, hypothesis（稳态假设）
- steps[]（load/fault_atom/wait/observe 按时序）
- success_criteria（可量化）
- risk_level
约束：
- 故障原子只能用已支持的 8 种（network delay/loss/partition、
  pod failure/kill、container-kill、stress cpu/memory）
- 故障原子参数必须在安全范围内（duration ≤ 300s 等）
- 优先覆盖历史上出过问题的链路
以 JSON 数组输出，不要解释文字。
```

### 5.3 场景模板库

常见场景沉淀为模板（如"依赖超时降级""实例宕机自愈""缓存失效穿透"），定时和事件触发可直接绑定模板，跳过生成步骤，加速执行。Agent 生成的优质场景也可固化为模板。

---

## 6. 审批策略（可开可关）

审批是可配置的工作流节点，支持三档策略，按触发模式 / 服务 / 风险等级灵活配置。

### 6.1 审批策略配置

```yaml
ApprovalPolicy:
  # 按触发模式设默认
  by_trigger:
    manual: require_approval        # 手动默认需审批
    scheduled: auto                 # 定时默认自动
    event: auto                     # 事件默认自动
  # 按风险等级覆盖
  by_risk_level:
    high: require_approval          # 高风险一律需审批，无视上面
    medium: inherit
    low: auto
  # 按环境覆盖（演练沙箱本就隔离，一般 auto）
  by_env:
    drill_sandbox: auto
  approvers: [team-sre-lead]        # 审批人
  timeout_hours: 24                 # 审批超时自动拒绝
```

### 6.2 审批节点实现（Human-in-the-loop）

```go
func (w *DrillWorkflow) approvalGate(ctx workflow.Context, scenario *Scenario) (bool, error) {
    policy := w.resolveApprovalPolicy(scenario)

    if policy == AutoApprove {
        return true, nil   // 自动放行，全自动演练
    }

    // 需人工审批：发通知，暂停等待信号（不占资源）
    w.notifyApprovers(scenario, policy.Approvers)
    var decision ApprovalDecision
    selector := workflow.NewSelector(ctx)
    // 等待审批信号或超时
    selector.AddReceive(workflow.GetSignalChannel(ctx, "approval"), func(c workflow.ReceiveChannel, more bool) {
        c.Receive(ctx, &decision)
    })
    selector.AddFuture(workflow.NewTimer(ctx, policy.TimeoutHours*time.Hour), func(f workflow.Future) {
        decision = ApprovalDecision{Approved: false, Reason: "审批超时自动拒绝"}
    })
    selector.Select(ctx)

    return decision.Approved, nil
}
```

### 6.3 全自动模式

当审批策略全设为 auto（如定时巡检场景），整条流程无人工介入：触发 → 自动生成场景 → 自动放行 → 自动执行 → 自动分析 → 自动归档。这正是"开自动、定时演练"的形态。

> **安全提醒**：全自动模式依赖下游护栏兜底——chaos-runner 的安全护栏、load-runner 的熔断阈值、演练环境的 Namespace 隔离共同保证即使无人审批也不会失控。高风险场景建议保留人工审批。

---

## 7. 定时演练调度

### 7.1 定时任务定义

```yaml
ScheduledDrill:
  id: weekly-order-regression
  name: 订单服务每周回归演练
  cron: "0 2 * * 1"                 # 每周一 02:00
  target_service: order-service
  scenario_source: template          # template | agent_generate
  scenario_template_id: tpl-dependency-degrade
  approval_policy: auto
  env_policy: retain-on-idle         # 复用环境
  enabled: true
  notify_on: [failure, finding]      # 失败或有发现时通知
```

### 7.2 调度实现

用 K8s CronJob 或 Temporal 的 cron 工作流触发。推荐 Temporal cron——与编排工作流同栈，天然支持上次未完成时的跳过/排队策略，避免演练堆叠。

```go
// Temporal cron 工作流
cronOptions := client.StartWorkflowOptions{
    ID:           "scheduled-drill-" + drill.ID,
    CronSchedule: drill.Cron,           // "0 2 * * 1"
    WorkflowExecutionErrorWhenAlreadyStarted: false,  // 上次没跑完则跳过本次
}
client.ExecuteWorkflow(ctx, cronOptions, DrillWorkflow, drill.ToInput())
```

### 7.3 定时演练的注意点

- 错峰：多个定时演练避免同一时刻拉起大量环境，调度时打散
- 环境复用：定时演练优先用 `retain-on-idle` 环境（见整体方案 6.6），避免每次重建
- 结果通知：仅在失败或有新发现时通知，避免"狼来了"

---

## 8. 执行编排：压测与故障原子时序

执行阶段按 `scenario.steps[].order` 顺序驱动，是 load-runner 与 chaos-runner 的协调中枢。

### 8.1 步骤执行器

```go
func (w *DrillWorkflow) executeSteps(ctx workflow.Context, scenario *Scenario) error {
    for _, step := range scenario.SortedSteps() {
        switch step.Type {
        case "load":
            // 调 load-runner 异步启动压测
            w.startLoadTest(ctx, step.Params)
        case "wait":
            workflow.Sleep(ctx, step.Params.Duration)
        case "fault_atom":
            // 调 chaos-runner 注入/回收一个故障原子
            if step.Action == "inject" {
                expID := w.injectFaultAtom(ctx, step.Params)
                w.recordActiveFault(expID)
            } else {
                w.recoverFaultAtom(ctx, step.Params.ExperimentID)
            }
        case "observe":
            // 观察窗口，期间监听熔断事件
            if aborted := w.observeWindow(ctx, step.Params.Duration); aborted {
                return w.abort(ctx, "观察期间触发熔断")
            }
        }
    }
    return nil
}
```

### 8.2 熔断联动

执行期间订阅 `loadtest.aborted` 事件。一旦 load-runner 熔断，orchestrator 立即：

1. 停止后续步骤
2. 调 `chaos-runner.RecoverAll(drill_id)` 回收所有故障原子
3. 调 `load-runner.StopLoadTest` 确保压测停止
4. 工作流转入 Aborted

> 即便 orchestrator 响应不及时，故障原子也会因 Chaos Mesh CR 的 duration 到期自动恢复，是双保险。

### 8.3 清理保证

无论正常完成还是 Aborted，工作流的 defer/finally 逻辑都确保：所有故障原子被回收、压测引擎被缩容、环境按租约策略处理（释放或保留）。

---

## 9. gRPC 接口与事件

### 9.1 gRPC 接口

```protobuf
service DrillOrchestrator {
  rpc StartDrill(StartDrillRequest) returns (StartDrillResponse);    // 手动触发
  rpc ApproveDrill(ApproveRequest) returns (ApproveResponse);        // 审批
  rpc GetDrillStatus(StatusRequest) returns (DrillStatus);
  rpc CancelDrill(CancelRequest) returns (CancelResponse);
  rpc CreateScheduledDrill(ScheduledDrillSpec) returns (ScheduledDrillResponse);
  rpc ListScenarioTemplates(Empty) returns (TemplateList);
}

message StartDrillRequest {
  string  target_service   = 1;
  string  scenario_source  = 2;   // agent_generate | template
  string  template_id      = 3;   // 用模板时
  string  trigger_mode     = 4;   // manual | scheduled | event
  ApprovalOverride approval = 5;   // 可覆盖默认审批策略
  string  requested_by     = 6;
}

message DrillStatus {
  string drill_id = 1;
  string phase    = 2;   // Triggered/GeneratingScenario/PendingApproval/Executing/Analyzing/Archived/Aborted
  Scenario scenario = 3;
  int32  current_step = 4;
  string abort_reason = 5;
}
```

### 9.2 订阅的事件

| 事件 | 来源 | 处理 |
|------|------|------|
| `deploy.completed` | CI/CD | 事件触发演练 |
| `loadtest.aborted` | load-runner | 熔断联动，回收故障原子 |
| `env.ready` | env-manager | 环境就绪，进入执行 |

### 9.3 发布的事件

| 事件 | 时机 | 订阅者 |
|------|------|--------|
| `drill.created` | 演练创建 | env-manager（准备环境） |
| `drill.executing` | 开始执行 | collector（标记时间线） |
| `drill.finished` | 执行完成 | analyzer / java-analyzer（触发分析） |
| `drill.archived` | 归档完成 | 知识库 |

---

## 10. 数据模型

```sql
CREATE TABLE drills (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    target_service  VARCHAR(128) NOT NULL,
    trigger_mode    VARCHAR(16)  NOT NULL,   -- manual/scheduled/event
    scenario        JSONB        NOT NULL,   -- 场景定义快照
    phase           VARCHAR(24)  NOT NULL,
    approval_required BOOLEAN     DEFAULT false,
    approved_by     VARCHAR(128),
    approved_at     TIMESTAMPTZ,
    drill_env_id    VARCHAR(128),            -- 关联演练环境
    abort_reason    TEXT,
    workflow_id     VARCHAR(128),            -- Temporal workflow ID
    requested_by    VARCHAR(128),
    created_at      TIMESTAMPTZ  DEFAULT now(),
    finished_at     TIMESTAMPTZ
);

CREATE TABLE scenario_templates (
    id           VARCHAR(64) PRIMARY KEY,
    name         VARCHAR(256) NOT NULL,
    definition   JSONB        NOT NULL,
    applicable_to VARCHAR(128),             -- 适用服务类型
    created_from VARCHAR(64),               -- agent_generated / manual
    created_at   TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE scheduled_drills (
    id              VARCHAR(64) PRIMARY KEY,
    name            VARCHAR(256) NOT NULL,
    cron            VARCHAR(64)  NOT NULL,
    target_service  VARCHAR(128) NOT NULL,
    scenario_source VARCHAR(16),
    template_id     VARCHAR(64),
    approval_policy VARCHAR(16),
    enabled         BOOLEAN DEFAULT true,
    last_run_at     TIMESTAMPTZ,
    next_run_at     TIMESTAMPTZ
);
```

---

## 11. 可观测性与审计

| 指标 | 说明 |
|------|------|
| `drill_total{trigger_mode,result}` | 演练次数（result=finished/aborted/rejected） |
| `drill_pending_approval` | 待审批数 |
| `drill_duration_seconds` | 演练全程耗时 |
| `scheduled_drill_skipped_total` | 定时演练因上次未完成被跳过次数 |

审计：每次触发、审批决策、执行步骤、熔断都落审计日志，含 drill_id、触发模式、审批人、时间戳，满足全自动模式下的可追溯。

---

## 12. 部署

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: drill-orchestrator
  namespace: sre-gym-system
spec:
  replicas: 2                       # 主备
  template:
    spec:
      serviceAccountName: drill-orchestrator
      priorityClassName: system-cluster-critical
      containers:
        - name: orchestrator
          image: <private-registry>/sre-gym/drill-orchestrator:v1.0
          env:
            - { name: TEMPORAL_ADDR, value: "temporal-frontend.sre-gym-system:7233" }
            - { name: DB_DSN, valueFrom: { secretKeyRef: { name: orch-db, key: dsn } } }
```

> 工作流执行依赖 Temporal 集群（也部署在 sre-gym-system）。orchestrator 本身无状态，工作流状态在 Temporal。

---

## 13. 开发任务拆解

### 里程碑 1：手动触发 + 基础编排（约 2 周）

- 项目脚手架 + proto + Temporal 接入
- 编排工作流骨架（状态机）
- StartDrill 手动触发
- 步骤执行器（load + fault_atom + wait + observe）
- 调通 load-runner 和 chaos-runner

**验收**：能手动发起一个写死的场景，按时序跑通"压测 + 注入故障原子 + 观察 + 回收"。

### 里程碑 2：场景自动生成 + 审批（约 2 周）

- 接 agent-gateway 自动生成场景
- 场景结构化校验
- 审批节点（Human-in-the-loop）+ 可配置策略
- 场景模板库

**验收**：Agent 能自动生成场景；审批可开可关；开自动时全流程无人介入。

### 里程碑 3：定时与事件触发 + 知识库（约 1.5 周）

- Temporal cron 定时演练
- 事件触发（订阅 deploy.completed）
- 熔断联动回收
- drill.finished 触发分析；归档知识库

**验收**：定时演练按 cron 自动跑；发布后自动演练；熔断时联动回收；结果入知识库。

---

## 14. 测试策略

- 单元：状态机流转、审批策略解析、步骤执行器各分支
- 集成（kind）：端到端跑全自动演练，验证与下游服务协调
- 联动：熔断时验证故障原子和压测都被回收
- 定时：验证上次未完成时本次被正确跳过，不堆叠
- 自举：杀 orchestrator，验证 Temporal 工作流从中断点恢复

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
