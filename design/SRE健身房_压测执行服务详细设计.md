# SRE 健身房 · 压测执行服务（load-runner）详细设计

**版本** v1.0（开发实现版）
**适用范围** 压测引擎确定为 JMeter 5.6 分布式；被演练资源全部运行在 Kubernetes 容器中
**配套文档** 《SRE 健身房 整体方案设计》《微服务架构方案》《故障注入服务详细设计》
**状态** 待开发

---

## 目录

1. [设计目标与范围](#1-设计目标与范围)
2. [前置条件与依赖](#2-前置条件与依赖)
3. [服务内部架构](#3-服务内部架构)
4. [压测全流程](#4-压测全流程)
5. [JMX 脚本自动生成](#5-jmx-脚本自动生成)
6. [JMeter 引擎弹性编排](#6-jmeter-引擎弹性编排)
7. [实时监控与自动熔断](#7-实时监控与自动熔断)
8. [压后聚合与分析衔接](#8-压后聚合与分析衔接)
9. [gRPC 接口定义](#9-grpc-接口定义)
10. [Agent Function Calling 工具集](#10-agent-function-calling-工具集)
11. [数据模型](#11-数据模型)
12. [与 chaos-runner 的联动](#12-与-chaos-runner-的联动)
13. [可观测性与审计](#13-可观测性与审计)
14. [RBAC 与部署](#14-rbac-与部署)
15. [开发任务拆解](#15-开发任务拆解)
16. [测试策略](#16-测试策略)

---

## 1. 设计目标与范围

`load-runner` 是 SRE 健身房执行层的压测执行服务，负责将上层 Agent 的压测意图转换为 JMeter 测试计划（JMX），弹性拉起分布式 JMeter 引擎，对演练 Namespace 内的目标应用发起全链路压测，实时监控并在异常时熔断，最后产出聚合报告交给 `analyzer`。

> **术语对齐**：与 `chaos-runner` 一致，本文档将一次最小的故障注入单元称为「故障原子」。压测本身不是故障原子，但「压测 + 若干故障原子按时序叠加」构成上层的「演练场景」。压测时序与故障原子的叠加由 `drill-orchestrator` 编排，load-runner 只负责把压测这一动作可靠执行。

### 1.1 核心目标

- 提供统一 gRPC 接口，让 `drill-orchestrator` / `agent-gateway` 以声明式方式发起压测
- 由 Agent 从 API 文档或流量录制自动生成 JMX，无需人工编写脚本
- 按预估负载弹性拉起 JMeter Controller + Agent 集群，压测后自动回收
- 实时监控压测指标，超阈值自动熔断，避免压垮演练环境或失控
- 产出标准化聚合报告，衔接 `analyzer` 做瓶颈与可用性分析

### 1.2 范围边界

**本服务负责**：JMX 生成、引擎编排、压测执行、实时监控与熔断、聚合报告产出、引擎回收。

**本服务不负责**：
- 故障注入（由 `chaos-runner` 负责）
- 演练时序编排（由 `drill-orchestrator` 负责）
- 报告的深度分析与可用性诊断（由 `analyzer` 负责，load-runner 只产出原始聚合数据）
- 遥测采集（实时指标从 `collector` 拉取）

### 1.3 关键设计决策

- 压测引擎在 `sre-gym-engine` Namespace 内以 Pod 形式运行，Controller + Agent 分布式架构，按需弹性扩缩，压测后缩容到 0。
- JMX 不由 LLM 直接输出 XML 字符串（易出格式错误），而是 Agent 通过 Function Calling 驱动结构化 JMX 构造器逐项填充，最后序列化为合法 JMX。
- 压测流量直接打到演练 Namespace 内被演练应用的 Service 入口，全链路真实流经下游中间件沙箱。

---

## 2. 前置条件与依赖

| 项 | 要求 |
|----|------|
| JMeter 版本 | 5.6（Controller 与 Agent 同镜像 `justb4/jmeter:5.6`） |
| 引擎 Namespace | `sre-gym-engine`（与演练沙箱隔离，但网络可达演练 Namespace 入口） |
| 网络 | 引擎 Namespace 到演练 Namespace 的 Service 必须可达（NetworkPolicy 放行 sre-gym-engine 入向，见整体方案 6.4） |
| 指标来源 | Prometheus（经 collector），用于实时监控与熔断 |
| 对象存储 | MinIO/S3，存放 JMX 脚本、JTL 结果、HTML 报告 |
| 元数据库 | PostgreSQL，存放压测任务记录 |

镜像登记（隔离集群需提前同步私有仓）：`justb4/jmeter:5.6`、load-runner 自身服务镜像。

---

## 3. 服务内部架构

`load-runner` 内部分为控制逻辑与受控的 JMeter 引擎两部分。

```
压测配置 Agent / drill-orchestrator（gRPC）
        │
┌───────▼─────────────────────────────────────┐
│ load-runner 服务（sre-gym-system）            │
│                                               │
│  ① gRPC API 层                                │
│     StartLoadTest / StopLoadTest              │
│     GetProgress / GetReport                   │
│        │                                      │
│  ② JMX 构造器     ③ 引擎编排器                │
│     结构化生成      Controller+Agent 弹性      │
│     JMX 文件        创建 / 缩容                │
│        │                │                     │
│  ④ 监控熔断器     ⑤ 报告聚合器                │
│     拉指标判阈值    JTL→聚合→上传              │
└────────┼────────────────┼─────────────────────┘
         │ 创建 Job/Deploy │ 拉指标(经 collector)
┌────────▼────────────────▼─────────────────────┐
│ JMeter 引擎（sre-gym-engine Namespace）        │
│   Controller（1） + Agent（N，弹性）           │
└────────┬───────────────────────────────────────┘
         │ 全链路施压
┌────────▼──────────────┐
│ 演练 Namespace          │ 被演练应用 Service 入口
│ （可叠加故障原子）       │ → 下游中间件沙箱
└────────────────────────┘
```

### 3.1 模块职责

| 模块 | 职责 |
|------|------|
| gRPC API 层 | 接收压测请求，参数校验，任务状态查询 |
| JMX 构造器 | 把抽象压测规格 + Agent 决策转为合法 JMX 文件 |
| 引擎编排器 | 按预估负载创建 Controller + N 个 Agent Pod，压测后缩容回收 |
| 监控熔断器 | 从 collector 拉实时指标，超阈值触发紧急停压 |
| 报告聚合器 | 解析 JTL，生成聚合报告，上传对象存储，发事件给 analyzer |

### 3.2 技术栈

- 语言：Go（与执行层一致，client-go 编排 Pod）
- JMX 构造：Go 模板 + 结构体序列化（生成合法 JMeter XML）
- 引擎管理：client-go 创建/删除 Job 与 Deployment
- 状态存储：PostgreSQL + 内存缓存活跃任务

---

## 4. 压测全流程

六步，端到端由 load-runner 驱动：

| 步骤 | 动作 | 负责模块 |
|------|------|---------|
| ① 脚本生成 | Agent 读取 API Spec / 流量录制，构造 JMX | JMX 构造器 |
| ② 引擎弹性启动 | 按预估 TPS 拉起 Controller + N Agent | 引擎编排器 |
| ③ 分布式压测 | 对演练 Namespace 入口全链路施压 | JMeter 引擎 |
| ④ 实时监控 | 拉 TPS/RT/错误率，判断是否熔断 | 监控熔断器 |
| ⑤ 聚合分析 | JTL 解析 → 聚合报告 → 交 analyzer | 报告聚合器 |
| ⑥ 引擎回收 | Controller + Agent 缩容到 0 | 引擎编排器 |

异常路径：监控阶段任一硬阈值被突破，立即紧急停压（缩容引擎），并通过事件通知 orchestrator，由其决定是否一并回收 chaos-runner 注入的故障原子。

---

## 5. JMX 脚本自动生成

### 5.1 设计原则

LLM 不直接输出 JMX XML，而是通过 Function Calling 调用结构化构造工具逐项填充，由 load-runner 序列化为合法 JMX。这样避免 XML 格式错误，且参数可校验。

### 5.2 JMX 构造工具（注册在 agent-gateway）

```json
[
  {
    "name": "create_thread_group",
    "description": "创建 JMeter 线程组，定义并发用户数与 Ramp-up 策略",
    "input_schema": {
      "properties": {
        "name":             {"type": "string"},
        "num_threads":      {"type": "integer", "description": "并发虚拟用户数"},
        "ramp_up_seconds":  {"type": "integer", "description": "爬坡到目标并发的时间"},
        "duration_seconds": {"type": "integer", "description": "持续压测时间"},
        "loop_count":       {"type": "integer", "description": "-1 表示按时间循环"}
      },
      "required": ["name", "num_threads", "ramp_up_seconds", "duration_seconds"]
    }
  },
  {
    "name": "add_http_sampler",
    "description": "向线程组添加 HTTP 请求采样器",
    "input_schema": {
      "properties": {
        "thread_group":  {"type": "string"},
        "name":          {"type": "string"},
        "method":        {"type": "string", "enum": ["GET","POST","PUT","DELETE","PATCH"]},
        "domain":        {"type": "string", "description": "目标 Service，如 order-svc.drill-xxx.svc"},
        "port":          {"type": "integer"},
        "path":          {"type": "string"},
        "body":          {"type": "string", "description": "请求体模板，支持 ${var} 占位"},
        "headers":       {"type": "object"},
        "assertions":    {"type": "array", "description": "响应断言，如状态码、响应时间、JSON 路径"}
      },
      "required": ["thread_group", "name", "method", "domain", "path"]
    }
  },
  {
    "name": "add_csv_data_set",
    "description": "添加 CSV 参数化数据源（用户名/订单号等）",
    "input_schema": {
      "properties": {
        "filename":     {"type": "string"},
        "variables":    {"type": "array", "items": {"type": "string"}},
        "sharing_mode": {"type": "string", "enum": ["all_threads","current_thread_group"]}
      }
    }
  },
  {
    "name": "add_response_extractor",
    "description": "从响应提取变量供后续请求使用（如登录 token）",
    "input_schema": {
      "properties": {
        "thread_group": {"type": "string"},
        "sampler":      {"type": "string"},
        "var_name":     {"type": "string"},
        "json_path":    {"type": "string", "description": "如 $.data.token"}
      }
    }
  },
  {
    "name": "finalize_jmx",
    "description": "完成 JMX 构造，校验并返回脚本句柄",
    "input_schema": {
      "properties": {"drill_id": {"type": "string"}}
    }
  }
]
```

### 5.3 Agent 生成脚本的推理流

```
1. 读取目标服务 OpenAPI Spec（或流量录制）
2. 提取关键接口，识别依赖链（login → create_order → query）
3. create_thread_group（按演练目标设并发与时长）
4. 链路首步：add_http_sampler(login) + add_response_extractor(token)
5. 核心接口：add_http_sampler(create_order)，header 带 ${token}
6. add_csv_data_set 参数化（订单数据等）
7. 为每个 sampler 配 assertion（状态码 200、RT < SLA）
8. finalize_jmx → load-runner 校验并落对象存储
```

### 5.4 压测参数智能推导

| 演练目标 | 参数推导 |
|----------|---------|
| 验证限流阈值（如 1000 QPS） | 目标并发按 阈值×1.2 阶梯加压 |
| 容量摸底 | 从 10% 基线梯度加压至出现错误，记录临界点 |
| 超时验证 | 恒定中等负载，配合 chaos-runner 逐步加大依赖延迟 |
| 冷启动验证 | 瞬时满载（ramp_up=0），观察初始化行为 |

---

## 6. JMeter 引擎弹性编排

### 6.1 引擎拓扑

- Controller：1 个，加载 JMX，协调 Agent，汇总结果（用 K8s Job）
- Agent：N 个，实际产生压力（用 Deployment，副本数 = N），开启 JMeter server 模式

N 的推导：`N = ceil(目标并发 / 单 Agent 安全并发数)`，单 Agent 安全并发数按资源配额估算（如 500），并设上限防止失控。

### 6.2 Agent Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: jmeter-agent-{drill_id}
  namespace: sre-gym-engine
spec:
  replicas: 3                       # 由编排器按预估 TPS 计算
  selector:
    matchLabels: { app: jmeter-agent, drill: "{drill_id}" }
  template:
    metadata:
      labels: { app: jmeter-agent, drill: "{drill_id}" }
    spec:
      containers:
        - name: jmeter-agent
          image: <private-registry>/justb4/jmeter:5.6
          command: ["jmeter-server"]
          args: ["-Djava.rmi.server.hostname=$(POD_IP)", "-Dserver.rmi.localport=50000"]
          env:
            - name: POD_IP
              valueFrom: { fieldRef: { fieldPath: status.podIP } }
          ports:
            - { containerPort: 1099 }
            - { containerPort: 50000 }
          resources:
            requests: { cpu: 500m, memory: 512Mi }
            limits:   { cpu: 2,    memory: 2Gi }
```

### 6.3 Controller Job

```yaml
apiVersion: batch/v1
kind: Job
metadata:
  name: jmeter-controller-{drill_id}
  namespace: sre-gym-engine
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: jmeter-controller
          image: <private-registry>/justb4/jmeter:5.6
          command: ["/bin/sh", "-c"]
          args:
            - >
              jmeter -n
              -t /scripts/{drill_id}.jmx
              -R {agent_ips}
              -l /results/{drill_id}.jtl
              -e -o /results/{drill_id}-html
              -Jjmeter.save.saveservice.output_format=csv
          volumeMounts:
            - { name: scripts, mountPath: /scripts }
            - { name: results, mountPath: /results }
      volumes:
        - name: scripts
          configMap: { name: jmx-{drill_id} }
        - name: results
          persistentVolumeClaim: { claimName: results-{drill_id} }
```

### 6.4 编排器逻辑

```go
func (o *EngineOrchestrator) Launch(ctx context.Context, task *LoadTask) error {
    // 1. 计算 Agent 副本数
    n := computeAgentReplicas(task.TargetTPS, o.config.PerAgentCapacity, o.config.MaxAgents)

    // 2. 把 JMX 写入 ConfigMap
    o.createJMXConfigMap(task.DrillID, task.JMXContent)

    // 3. 创建 Agent Deployment，等待全部 Ready
    o.createAgentDeployment(task.DrillID, n)
    agentIPs := o.waitAgentsReady(task.DrillID, n, timeout=2*time.Minute)

    // 4. 创建 Controller Job（注入 agent IP 列表）
    o.createControllerJob(task.DrillID, agentIPs)

    return nil
}

func (o *EngineOrchestrator) Teardown(ctx context.Context, drillID string) {
    // 缩容到 0：删除 Controller Job + Agent Deployment + JMX ConfigMap
    o.deleteControllerJob(drillID)
    o.deleteAgentDeployment(drillID)
    o.deleteJMXConfigMap(drillID)
    // results PVC 保留，等报告聚合完成后再清理
}
```

---

## 7. 实时监控与自动熔断

### 7.1 监控指标

监控熔断器以固定周期（如 10s）从 collector 拉取压测期间指标：

| 指标 | PromQL（示意） | 用途 |
|------|---------------|------|
| 错误率 | `rate(http_requests_total{status=~"5..",drill}[1m])` | 熔断判定 |
| P99 延迟 | `histogram_quantile(0.99, ...{drill})` | 熔断判定 |
| 实时 TPS | `rate(http_requests_total{drill}[30s])` | 进度展示 |
| 目标资源饱和度 | CPU/内存 limit 比 | 进度展示 |

### 7.2 熔断器

```go
func (m *Monitor) Loop(ctx context.Context, task *LoadTask) {
    ticker := time.NewTicker(10 * time.Second)
    for {
        select {
        case <-ctx.Done():
            return
        case <-ticker.C:
            metrics := m.collector.Query(task.DrillID, monitorQueries)
            m.repo.RecordMetricsPoint(task.ID, metrics)   // 落库供进度查询

            // 硬阈值熔断
            if metrics.ErrorRate > task.Thresholds.MaxErrorRate {
                m.emergencyStop(task, fmt.Sprintf("错误率 %.1f%% 超限", metrics.ErrorRate*100))
                return
            }
            if metrics.P99Ms > task.Thresholds.MaxP99Ms {
                m.emergencyStop(task, fmt.Sprintf("P99 %dms 超限", metrics.P99Ms))
                return
            }
        }
    }
}

func (m *Monitor) emergencyStop(task *LoadTask, reason string) {
    log.Warn("压测紧急熔断", "drill", task.DrillID, "reason", reason)
    // 1. 缩容引擎
    m.orchestrator.Teardown(context.Background(), task.DrillID)
    // 2. 标记任务状态
    m.repo.MarkAborted(task.ID, reason)
    // 3. 发事件，由 orchestrator 决定是否回收叠加的故障原子
    m.eventBus.Publish("loadtest.aborted", AbortedEvent{DrillID: task.DrillID, Reason: reason})
}
```

### 7.3 熔断阈值配置

```yaml
thresholds:
  maxErrorRate: 0.05        # 错误率 5% 熔断
  maxP99Ms:     5000        # P99 5s 熔断
  maxDurationSeconds: 1800  # 单次压测最长 30 分钟兜底
```

---

## 8. 压后聚合与分析衔接

### 8.1 聚合报告内容

报告聚合器解析 Controller 产出的 JTL，生成标准化聚合数据：

| 字段 | 说明 |
|------|------|
| max_tps / avg_tps | 峰值与平均吞吐 |
| p50/p90/p99_ms | 响应时间分位 |
| error_rate | 总错误率 |
| per_api_stats | 每个接口的 TPS/RT/错误率明细 |
| error_breakdown | 错误按状态码/类型分类 |
| metrics_timeline | 监控期间的指标时间序列（含故障原子注入时刻打标） |

### 8.2 衔接 analyzer

load-runner 只产出**原始聚合数据**，不做可用性诊断。聚合完成后：

1. 上传 JTL、HTML 报告、聚合 JSON 到对象存储
2. 发布 `loadtest.completed` 事件，载荷含报告位置和聚合摘要
3. `analyzer` 订阅该事件，拉取聚合数据 + Trace/Logs，做瓶颈定位与可用性设计分析

> 故障原子注入时刻已由 chaos-runner 发布的 `chaos.injected/recovered` 事件打标到时间线，analyzer 据此关联"故障发生"与"指标变化"做因果分析。

---

## 9. gRPC 接口定义

```protobuf
syntax = "proto3";
package sregym.load.v1;
option go_package = "github.com/sre-gym/load-runner/api/v1";

service LoadRunner {
  rpc StartLoadTest(StartRequest) returns (StartResponse);
  rpc StopLoadTest(StopRequest)   returns (StopResponse);   // 主动停压
  rpc GetProgress(ProgressRequest) returns (ProgressResponse);
  rpc GetReport(ReportRequest)     returns (ReportResponse);
}

message StartRequest {
  string drill_id          = 1;
  string target_namespace  = 2;   // 演练 Namespace
  LoadSpec spec            = 3;
  Thresholds thresholds    = 4;
  string requested_by      = 5;
}

message LoadSpec {
  oneof source {
    string openapi_spec_ref   = 1;  // OpenAPI 文档引用
    string traffic_recording_ref = 2; // 流量录制引用
    string jmx_ref            = 3;  // 直接提供 JMX（高级用法）
  }
  int32 target_tps          = 4;
  int32 ramp_up_seconds     = 5;
  int32 duration_seconds    = 6;
}

message Thresholds {
  double max_error_rate   = 1;
  int32  max_p99_ms       = 2;
  int32  max_duration_seconds = 3;
}

message StartResponse {
  string load_test_id = 1;
  string status       = 2;   // launching / rejected
  string reject_reason= 3;
}

message ProgressResponse {
  string phase        = 1;   // GeneratingScript/LaunchingEngine/Running/Aggregating/Finished/Aborted
  double current_tps  = 2;
  int32  current_p99_ms = 3;
  double current_error_rate = 4;
  int32  elapsed_seconds = 5;
}

message ReportResponse {
  string report_ref   = 1;   // 对象存储位置
  AggregateStats stats = 2;
}
```

---

## 10. Agent Function Calling 工具集

除第 5.2 的 JMX 构造工具外，向 Agent 暴露压测控制工具：

```json
[
  {
    "name": "start_load_test",
    "description": "对演练目标发起全链路压测。可指定目标 TPS、爬坡时间、持续时间和熔断阈值。",
    "input_schema": {
      "properties": {
        "drill_id":         {"type": "string"},
        "target_namespace": {"type": "string"},
        "target_tps":       {"type": "integer"},
        "ramp_up_seconds":  {"type": "integer"},
        "duration_seconds": {"type": "integer"},
        "max_error_rate":   {"type": "number", "description": "熔断错误率阈值 0-1"},
        "max_p99_ms":       {"type": "integer"}
      },
      "required": ["drill_id", "target_namespace", "target_tps", "duration_seconds"]
    }
  },
  {
    "name": "get_load_test_progress",
    "description": "查询压测实时进度：当前 TPS、P99、错误率、阶段。",
    "input_schema": {
      "properties": {"load_test_id": {"type": "string"}},
      "required": ["load_test_id"]
    }
  },
  {
    "name": "stop_load_test",
    "description": "主动停止压测并回收引擎。",
    "input_schema": {
      "properties": {"load_test_id": {"type": "string"}},
      "required": ["load_test_id"]
    }
  },
  {
    "name": "get_load_test_report",
    "description": "获取压测聚合报告（TPS/RT/错误率/各接口明细）。",
    "input_schema": {
      "properties": {"load_test_id": {"type": "string"}},
      "required": ["load_test_id"]
    }
  }
]
```

---

## 11. 数据模型

```sql
CREATE TABLE load_tests (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id         VARCHAR(64)  NOT NULL,
    target_namespace VARCHAR(128) NOT NULL,
    jmx_ref          VARCHAR(256),            -- JMX 在对象存储的位置
    target_tps       INTEGER,
    ramp_up_seconds  INTEGER,
    duration_seconds INTEGER,
    agent_replicas   INTEGER,                 -- 实际拉起的 Agent 数
    phase            VARCHAR(24)  NOT NULL,    -- GeneratingScript/LaunchingEngine/Running/Aggregating/Finished/Aborted
    thresholds       JSONB        NOT NULL,
    report_ref       VARCHAR(256),            -- 聚合报告位置
    aborted_reason   TEXT,
    requested_by     VARCHAR(128),
    started_at       TIMESTAMPTZ  DEFAULT now(),
    finished_at      TIMESTAMPTZ
);

CREATE TABLE load_test_metrics (              -- 监控时间序列
    id            BIGSERIAL PRIMARY KEY,
    load_test_id  UUID NOT NULL REFERENCES load_tests(id),
    ts            TIMESTAMPTZ NOT NULL,
    tps           DOUBLE PRECISION,
    p99_ms        INTEGER,
    error_rate    DOUBLE PRECISION
);

CREATE INDEX idx_load_drill   ON load_tests(drill_id);
CREATE INDEX idx_load_metrics ON load_test_metrics(load_test_id, ts);
```

---

## 12. 与 chaos-runner 的联动

压测与故障注入在演练中常需联动（如"压测进行中注入依赖延迟，观察降级"）。两者由 `drill-orchestrator` 编排，彼此不直接调用。

### 12.1 典型联动时序（orchestrator 驱动）

```
orchestrator:
  1. load-runner.StartLoadTest(target_tps=500, duration=600s)   # 先建立基线压力
  2. 等待 60s，确认基线稳定（查 load-runner 进度）
  3. chaos-runner.InjectFault(network_delay, payment-svc, 3000ms, duration=120s)  # 叠加故障原子
  4. 持续观察 load-runner 进度 + collector 指标
  5. 故障原子到期自动恢复 / 或主动 RecoverFault
  6. 等待压测自然结束
  7. load-runner 产出报告 → analyzer 关联分析
```

### 12.2 熔断联动

load-runner 熔断时发 `loadtest.aborted` 事件，orchestrator 订阅后立即调用 `chaos-runner.RecoverAll(drill_id)`，确保压测中止时叠加的故障原子也一并回收，环境快速恢复。

> 即使 orchestrator 未及时响应，chaos-runner 注入的故障原子也会因 Chaos Mesh CR 的 duration 到期自动恢复（见故障注入服务设计 7.3），是双保险。

---

## 13. 可观测性与审计

### 13.1 Metrics（Prometheus）

| 指标 | 类型 | 说明 |
|------|------|------|
| `load_test_total{result}` | Counter | 压测次数（result=finished/aborted/rejected） |
| `load_test_active` | Gauge | 进行中的压测数 |
| `load_test_agent_replicas` | Gauge | 当前 Agent 副本数 |
| `load_test_abort_total{reason}` | Counter | 熔断次数按原因 |
| `jmx_generate_duration_seconds` | Histogram | 脚本生成耗时 |

### 13.2 审计

每次 StartLoadTest / StopLoadTest / 熔断都落审计日志，含 drill_id、目标、参数、调用方、结果、时间戳。

### 13.3 事件

| 事件 | 时机 | 订阅者 |
|------|------|--------|
| `loadtest.started` | 压测开始 | collector（打标时间线起点） |
| `loadtest.aborted` | 熔断 | orchestrator（联动回收故障原子） |
| `loadtest.completed` | 压测完成 | analyzer（触发分析） |

---

## 14. RBAC 与部署

### 14.1 RBAC

load-runner 需在 `sre-gym-engine` 管理 Job/Deployment/ConfigMap/PVC，并读取演练 Namespace 的 Service（确定压测入口）。

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata:
  name: load-runner-role
rules:
  - apiGroups: ["batch"]
    resources: ["jobs"]
    verbs: ["create", "delete", "get", "list", "watch"]
  - apiGroups: ["apps"]
    resources: ["deployments"]
    verbs: ["create", "delete", "get", "list", "watch"]
  - apiGroups: [""]
    resources: ["configmaps", "persistentvolumeclaims", "pods"]
    verbs: ["create", "delete", "get", "list", "watch"]
  - apiGroups: [""]
    resources: ["services"]               # 读演练 Namespace 的 Service
    verbs: ["get", "list"]
```

> 引擎资源全部限定在 `sre-gym-engine` Namespace；对演练 Namespace 只有 Service 读权限，不能修改演练沙箱。

### 14.2 Deployment

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: load-runner
  namespace: sre-gym-system
spec:
  replicas: 2
  template:
    spec:
      serviceAccountName: load-runner
      priorityClassName: system-cluster-critical
      containers:
        - name: load-runner
          image: <private-registry>/sre-gym/load-runner:v1.0
          ports:
            - { name: grpc, containerPort: 9090 }
            - { name: metrics, containerPort: 9091 }
          env:
            - { name: ENGINE_NAMESPACE, value: "sre-gym-engine" }
            - { name: PER_AGENT_CAPACITY, value: "500" }
            - { name: MAX_AGENTS, value: "20" }
          resources:
            requests: { cpu: 200m, memory: 256Mi }
            limits:   { cpu: 1,    memory: 512Mi }
```

两副本下用 leaderelection 选主，只有 leader 运行监控熔断循环，避免重复处理；两副本都可接 gRPC 请求。

---

## 15. 开发任务拆解

### 里程碑 1：JMX 生成 + 单机压测（约 2 周）

| 任务 | 产出 |
|------|------|
| 项目脚手架 + proto + 代码生成 | gRPC 桩 |
| JMX 构造器（线程组 + HTTP 采样器 + 断言） | 能生成合法 JMX |
| 接入 agent-gateway 的 JMX 构造工具 | Agent 可生成脚本 |
| 单机 Controller（先不分布式） | 跑通一次压测 |
| 任务记录表 + 报告上传对象存储 | 结果可取 |

**验收**：Agent 能从 OpenAPI Spec 生成 JMX，单 Controller 对演练 Namespace 压测并产出报告。

### 里程碑 2：分布式引擎 + 弹性编排（约 2 周）

| 任务 | 产出 |
|------|------|
| Agent Deployment 编排 + waitReady | 多 Agent 分布式 |
| Controller Job 注入 agent IP | RMI 分布式压测 |
| 副本数推导 + 上限保护 | 弹性 |
| Teardown 缩容回收 | 用完即回收 |
| 领导者选举 | 多副本安全 |

**验收**：按目标 TPS 自动拉起 N 个 Agent 分布式压测，结束后引擎缩容到 0。

### 里程碑 3：监控熔断 + 分析衔接（约 1.5 周）

| 任务 | 产出 |
|------|------|
| 从 collector 拉指标 | 实时监控 |
| 熔断器 + 紧急停压 | 自动熔断 |
| JTL 解析 + 聚合报告 | 标准化报告 |
| loadtest.* 事件发布 | 与 analyzer/collector 联动 |
| 与 chaos-runner 熔断联动（经 orchestrator） | 联动回收 |

**验收**：压测超阈值自动熔断并缩容；完成后产出聚合报告并触发 analyzer；熔断时叠加的故障原子被联动回收。

---

## 16. 测试策略

### 16.1 单元测试

- JMX 构造器：给定工具调用序列，断言生成的 JMX 合法且语义正确（用 JMeter headless 校验可加载）
- 副本数推导：边界用例（极小/极大 TPS、上限保护）
- 熔断器：各阈值的触发/不触发

### 16.2 集成测试（kind）

- 在 kind 部署一个简单目标应用，端到端跑：生成 JMX → 拉起分布式引擎 → 压测 → 出报告 → 缩容
- 验证 Agent 全部 Ready 后 Controller 才启动
- 验证熔断能正确缩容引擎

### 16.3 联动测试

- 与 chaos-runner 联动：压测中注入网络延迟故障原子，验证报告时间线正确打标，熔断时故障原子被回收

### 16.4 自举测试

- 杀掉 load-runner leader：备副本接管监控；进行中的压测 Controller Job 不受影响；重启后能从库恢复任务跟踪
- 引擎 Agent Pod 被驱逐：验证压测降级而非整体失败（JMeter 部分 Agent 失联的容错）

---

## 附录：与其他服务的交互

| 交互方 | 方向 | 内容 |
|--------|------|------|
| drill-orchestrator | 调入 | 发起/停止压测，编排与故障原子的时序 |
| agent-gateway | 调入 | Agent 的 JMX 构造与压测控制 Function Calling |
| collector | 调出 | 拉实时指标 |
| analyzer | 事件 | loadtest.completed 触发分析 |
| chaos-runner | 间接 | 经 orchestrator 联动，不直接调用 |
| 对象存储 | 调出 | JMX/JTL/报告存取 |
| PostgreSQL | 调出 | 任务与指标记录 |

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
