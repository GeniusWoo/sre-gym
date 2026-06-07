# SRE 健身房 · 数据采集与分析服务详细设计（collector + analyzer）

**版本** v1.0（开发实现版）
**适用范围** 可观测性基于 Prometheus + Jaeger + Loki；通用黑盒分析（与 java-analyzer 代码级分析互补）
**配套文档** 《整体方案设计》《微服务架构方案》《Java 运行时分析服务详细设计》《压测执行服务详细设计》《故障注入服务详细设计》
**状态** 待开发

---

## 目录

1. [设计目标与职责划分](#1-设计目标与职责划分)
2. [数据采集分析链路](#2-数据采集分析链路)
3. [collector：采集聚合](#3-collector采集聚合)
   - 3.1 统一查询接口
   - 3.2 时间线打标
   - 3.3 实时指标流
   - 3.4 数据预处理
4. [analyzer：通用黑盒诊断](#4-analyzer通用黑盒诊断)
   - 4.1 诊断维度
   - 4.2 可用性问题识别
   - 4.3 容量评估
   - 4.4 与 java-analyzer 的合并
5. [演练总报告](#5-演练总报告)
6. [gRPC 接口与事件](#6-grpc-接口与事件)
7. [数据模型](#7-数据模型)
8. [部署](#8-部署)
9. [开发任务拆解](#9-开发任务拆解)
10. [测试策略](#10-测试策略)

---

## 1. 设计目标与职责划分

演练的数据采集与分析由两个服务协作：

| 服务 | 定位 | 负责 |
|------|------|------|
| `collector` | 数据管道 | 统一采集 Metrics/Trace/Logs，时间线打标，提供查询与实时流 |
| `analyzer` | 通用黑盒诊断 | 基于遥测数据做瓶颈定位、可用性诊断、容量评估，合并代码级诊断出总报告 |

**与 java-analyzer 的分工**（关键）：

| | analyzer | java-analyzer |
|---|---------|---------------|
| 视角 | 黑盒（外部症状） | 白盒（代码内部） |
| 数据 | Metrics/Trace/Logs | 运行时探针 + 字节码 |
| 适用 | 所有语言 | 仅 Java |
| 产出 | "系统表现出什么症状" | "代码哪一行导致" |

两者结果在 analyzer 合并成演练总报告：analyzer 给症状和容量结论，java-analyzer 给代码根因，互为印证。

---

## 2. 数据采集分析链路

```
遥测数据源（演练 Namespace）
  Prometheus 指标 · Jaeger Trace · Loki 日志
        │
        ▼
collector：统一采集 + 时间线打标 + 实时流
        │                          │
        │ 演练窗口数据              │ 实时指标流
        ▼                          ▼
analyzer：黑盒诊断              load-runner（熔断判定）
  瓶颈/可用性/容量
        │
        ▼
合并 java-analyzer 代码级诊断
        │
        ▼
演练总报告 → 归档知识库
```

---

## 3. collector：采集聚合

collector 是演练数据的统一入口。各分析消费者（analyzer、load-runner、java-analyzer）不直接查 Prometheus/Jaeger/Loki，而是经 collector 统一获取——屏蔽后端差异，并保证时间线一致。

### 3.1 统一查询接口

```go
// 按演练时间窗口统一拉取三类遥测
func (c *Collector) QueryDrillData(drillID string, window TimeRange) *DrillData {
    return &DrillData{
        Metrics: c.prometheus.QueryRange(c.metricsQueries(drillID), window),
        Traces:  c.jaeger.QuerySlowTraces(drillID, window, threshold=500*ms),
        Logs:    c.loki.QueryErrors(drillID, window),
        Timeline: c.getTimeline(drillID),    // 已打标的事件时间线
    }
}
```

查询按 drill_id 过滤（演练流量带 drill 标签），只取本次演练的数据。

### 3.2 时间线打标

这是 collector 的核心增值：把演练过程中的关键事件打到统一时间线上，让分析能做因果关联。

```
订阅事件，构建时间线：
  T0  loadtest.started      （load-runner）压测起点
  T1  chaos.injected        （chaos-runner）注入 payment 延迟 3.5s
  T2  chaos.recovered       （chaos-runner）故障恢复
  T3  loadtest.completed    （load-runner）压测结束

→ 指标/Trace 数据叠加这条时间线，
  analyzer 和 java-analyzer 都能判断"某指标突变发生在哪个事件之后"
```

```go
func (c *Collector) onEvent(e Event) {
    switch e.Type {
    case "loadtest.started", "loadtest.completed",
         "chaos.injected", "chaos.recovered",
         "drill.executing":
        c.timeline.Append(e.DrillID, TimelinePoint{
            Ts: e.Timestamp, Type: e.Type, Detail: e.Payload,
        })
    }
}
```

### 3.3 实时指标流

压测期间，load-runner 需要实时指标做熔断判定。collector 提供低延迟的实时指标流（不走批量查询）：

```protobuf
rpc StreamMetrics(StreamRequest) returns (stream MetricPoint);
```

```go
// load-runner 订阅；collector 周期推送关键指标
func (c *Collector) StreamMetrics(req *StreamRequest, stream Collector_StreamMetricsServer) error {
    ticker := time.NewTicker(5 * time.Second)
    for range ticker.C {
        point := c.prometheus.QueryInstant(c.realtimeQueries(req.DrillID))
        stream.Send(&MetricPoint{
            ErrorRate: point.ErrorRate, P99Ms: point.P99, Tps: point.TPS,
        })
    }
}
```

### 3.4 数据预处理

- 降采样：长演练的高频指标降采样，控制传给 analyzer 的数据量
- 格式归一：三类后端数据统一成内部结构，analyzer 不感知后端
- 慢链路提取：从海量 Trace 中只提取慢调用链 Top N（按耗时），减少 LLM 分析负担

---

## 4. analyzer：通用黑盒诊断

analyzer 消费 collector 的数据，做黑盒分析——不看代码，从外部症状推断问题。

### 4.1 诊断维度

| 维度 | 分析内容 | 数据来源 |
|------|---------|---------|
| 性能瓶颈 | P99 突变、吞吐拐点、资源饱和度 | Metrics |
| 慢调用链 | 哪个服务/调用是耗时大头 | Trace |
| 错误分析 | 错误类型分布、抛错服务 | Logs + Metrics |
| 可用性设计 | 熔断/重试/容量等设计问题 | 综合 |
| 容量评估 | 安全水位、扩缩容建议 | Metrics |

### 4.2 可用性问题识别

对应整体方案 8.1 的问题模式（黑盒视角）：

| 运行态现象 | 推断的设计问题 |
|-----------|---------------|
| 错误时 QPS 不降反升 | 重试无退避（重试风暴） |
| 一个依赖慢→全链路 RT 飙升 | 无隔离（无 Bulkhead） |
| 缓存失效时 DB 压力周期暴涨 | 缓存击穿无保护 |
| 熔断后流量仍打故障服务 | 熔断未生效 |
| 故障注入后指标无降级 | 缺降级策略 |

analyzer 结合时间线判断因果：

```go
func (a *Analyzer) Analyze(drillID string) *AnalysisReport {
    data := a.collector.QueryDrillData(drillID, a.drillWindow(drillID))

    // LLM 综合诊断（经 agent-gateway 的诊断 Agent）
    report := a.agentGateway.RunAgent("diagnosis-agent", map[string]any{
        "scenario":  a.getScenario(drillID),
        "timeline":  data.Timeline,           // 关键：故障注入时刻
        "metrics":   a.summarize(data.Metrics),
        "slow_traces": data.Traces,
        "error_logs":  a.summarize(data.Logs),
    })
    return report
}
```

> 诊断 Agent 也走 agent-gateway 统一管理，不直连 LLM。

### 4.3 容量评估

```go
capacityQueries := map[string]string{
    "cpu_saturation":    "...",  // 实际/limit
    "memory_saturation": "...",
    "db_connections":    "...",  // 活跃/最大
    "thread_pool":       "...",
}
// 找到饱和度先到瓶颈的资源 → 安全水位 → 扩缩建议
```

输出：瓶颈资源、安全 TPS 水位、扩缩容建议（如"payment-service 增至 6 副本可支撑 2400 TPS"）。

### 4.4 与 java-analyzer 的合并

analyzer 是总报告的汇聚点。它订阅 `java_analysis.completed`，把代码级诊断合并进来：

```
analyzer 黑盒结论：
  "订单服务在 payment 延迟时 P99 飙升、线程池打满、无熔断触发"
        +
java-analyzer 代码结论：
  "OrderService.createOrder 第 142 行同步调用无超时的 payment"
        ↓
合并：症状 + 根因 = 完整诊断
  "订单链路无隔离的根因在 createOrder 第 142 行——
   同步无超时调用 payment，建议加熔断+超时（代码示例见 java-analyzer）"
```

合并逻辑按问题关联：黑盒发现的"线程池打满"与代码发现的"无超时同步调用"指向同一问题，合并为一条高置信结论，避免报告里重复列两条。

---

## 5. 演练总报告

analyzer 产出最终的演练总报告，结构对应整体方案 8.4，并融合代码级诊断：

```json
{
  "drill_id": "drill-order-service-...",
  "scenario": "支付依赖变慢时订单链路降级验证",
  "overall_health_score": 72,
  "hypothesis_validated": true,
  "timeline": [ {"ts": "...", "event": "chaos.injected", "detail": "payment delay 3500ms"} ],
  "issues": [
    {
      "severity": "high",
      "category": "隔离/超时",
      "symptom": "（黑盒）payment 延迟后 createOrder P99 升至 3200ms，线程池 200/200 打满，无熔断",
      "root_cause": "（代码）OrderService.createOrder 第 142 行同步无超时调用 payment",
      "code_location": { "class": "...OrderService", "method": "createOrder", "line": 142 },
      "recommendation": "加 timeout + Resilience4j 熔断舱壁；代码示例见附件",
      "evidence_sources": ["analyzer", "java-analyzer"]
    }
  ],
  "capacity_assessment": { "bottleneck": "...", "safe_capacity": "1600 TPS", "scale": "..." },
  "next_drill_suggestions": ["验证修复后重试策略", "测试连接池耗尽场景"]
}
```

报告归档知识库（向量化），供后续演练 Agent 检索参考。

---

## 6. gRPC 接口与事件

### 6.1 collector 接口

```protobuf
service Collector {
  rpc QueryDrillData(QueryRequest) returns (DrillData);          // 批量查询（analyzer 用）
  rpc StreamMetrics(StreamRequest) returns (stream MetricPoint); // 实时流（load-runner 用）
  rpc GetTimeline(TimelineRequest) returns (Timeline);
  // 以下注册到 agent-gateway 作为只读工具
  rpc QueryMetrics(MetricsQuery) returns (MetricsResult);
  rpc QueryTraces(TracesQuery) returns (TracesResult);
  rpc QueryLogs(LogsQuery) returns (LogsResult);
}
```

### 6.2 analyzer 接口

```protobuf
service Analyzer {
  rpc Analyze(AnalyzeRequest) returns (AnalyzeResponse);   // 触发分析
  rpc GetReport(ReportRequest) returns (DrillReport);      // 取总报告
}
```

### 6.3 事件

| 事件 | 服务 | 方向 | 说明 |
|------|------|------|------|
| `loadtest.started/completed` | collector | 订阅 | 打时间线 + 触发 |
| `chaos.injected/recovered` | collector | 订阅 | 打时间线 |
| `drill.finished` | analyzer | 订阅 | 触发分析 |
| `java_analysis.completed` | analyzer | 订阅 | 合并代码级诊断 |
| `report.generated` | analyzer | 发布 | 报告完成，通知 orchestrator/知识库/BFF |

> analyzer 需等 java-analyzer 完成（Java 服务）才出最终报告；非 Java 服务无 java_analysis，直接出黑盒报告。设超时：java-analyzer 超时未返回则先出黑盒报告，代码诊断后续补充。

---

## 7. 数据模型

```sql
-- collector：时间线
CREATE TABLE drill_timelines (
    id        BIGSERIAL PRIMARY KEY,
    drill_id  VARCHAR(64) NOT NULL,
    ts        TIMESTAMPTZ NOT NULL,
    event_type VARCHAR(32) NOT NULL,
    detail    JSONB
);
CREATE INDEX idx_timeline_drill ON drill_timelines(drill_id, ts);

-- analyzer：报告
CREATE TABLE drill_reports (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id      VARCHAR(64) NOT NULL UNIQUE,
    health_score  INTEGER,
    hypothesis_validated BOOLEAN,
    issues        JSONB,           -- 合并后的问题列表
    capacity      JSONB,
    suggestions   JSONB,
    report_ref    VARCHAR(256),    -- 完整报告对象存储位置
    has_code_analysis BOOLEAN,     -- 是否含 java-analyzer 结果
    created_at    TIMESTAMPTZ DEFAULT now()
);
```

> collector 的遥测原始数据不落库（量大），按需从 Prometheus/Jaeger/Loki 实时查；只有时间线和报告落库。演练归档时可把指标快照导出对象存储（整体方案 6.5）。

---

## 8. 部署

```yaml
# collector：HPA 弹性（数据拉取负载）
apiVersion: apps/v1
kind: Deployment
metadata: { name: collector, namespace: sre-gym-system }
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: collector
          image: <private-registry>/sre-gym/collector:v1.0
          env:
            - { name: PROMETHEUS_URL, value: "http://prometheus.monitoring:9090" }
            - { name: JAEGER_URL, value: "http://jaeger-query.monitoring:16686" }
            - { name: LOKI_URL, value: "http://loki.monitoring:3100" }
---
# analyzer：HPA 弹性（待分析任务队列）
apiVersion: apps/v1
kind: Deployment
metadata: { name: analyzer, namespace: sre-gym-system }
spec:
  replicas: 2
  template:
    spec:
      containers:
        - name: analyzer
          image: <private-registry>/sre-gym/analyzer:v1.0
```

两者都无状态，HPA 弹性。collector 按数据拉取负载扩缩，analyzer 按待分析队列扩缩。

---

## 9. 开发任务拆解

### 里程碑 1：collector 采集与时间线（约 2 周）

- 对接 Prometheus/Jaeger/Loki 的统一查询
- QueryDrillData 按演练窗口拉取
- 事件订阅 + 时间线打标
- StreamMetrics 实时流（供 load-runner）
- 慢链路提取、降采样、格式归一

**验收**：能按 drill_id 统一拉取三类数据并叠加时间线；load-runner 能消费实时指标流熔断。

### 里程碑 2：analyzer 黑盒诊断（约 2 周）

- 接 collector 数据
- 接 agent-gateway 的诊断 Agent
- 瓶颈定位 + 可用性问题识别 + 容量评估
- 黑盒报告产出

**验收**：演练后能产出含瓶颈、可用性问题、容量建议的黑盒报告，问题与时间线因果对齐。

### 里程碑 3：合并 + 总报告 + 归档（约 1.5 周）

- 订阅 java_analysis.completed，合并代码级诊断
- 合并逻辑（黑盒症状 + 代码根因关联去重）
- 总报告产出 + report.generated 事件
- 归档知识库（向量化）
- java-analyzer 超时降级（先出黑盒报告）

**验收**：Java 服务演练产出融合症状+代码根因的总报告；非 Java 服务出黑盒报告；报告入知识库可检索。

---

## 10. 测试策略

- 单元：时间线打标、慢链路提取、合并去重逻辑、容量评估
- 集成（kind）：构造一次完整演练数据，端到端验证采集→时间线→诊断→报告
- 因果对齐：验证指标突变点正确归因到对应时间线事件
- 合并：验证黑盒"线程池打满"与代码"无超时调用"被合并为一条结论而非重复两条
- 降级：java-analyzer 超时时，analyzer 先出黑盒报告，后续补充代码诊断
- 实时流：验证 StreamMetrics 延迟满足 load-runner 熔断时效要求

---

## 附录：与其他服务的关系

| 服务 | 关系 |
|------|------|
| Prometheus/Jaeger/Loki | collector 的数据后端 |
| load-runner | 消费 collector 实时流做熔断 |
| chaos-runner / load-runner | 发事件给 collector 打时间线 |
| java-analyzer | analyzer 合并其代码级诊断 |
| agent-gateway | analyzer 经诊断 Agent 分析；collector 注册查询只读工具 |
| drill-orchestrator | drill.finished 触发 analyzer；report.generated 回告 |
| 知识库 | 总报告归档，供后续检索 |

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
