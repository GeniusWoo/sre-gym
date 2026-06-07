# SRE 健身房 · Java 运行时分析服务（java-analyzer）详细设计

**版本** v1.1（开发实现版）
**适用范围** 仅 Java 微服务；复用现有 SkyWalking（新版 10.x）运行时观测 + 部署包/字节码代码层面分析
**配套文档** 《整体方案设计》《微服务架构方案》《演练编排服务详细设计》
**状态** 待开发
**v1.1 变更** 运行时观测从"自封 arthas-core 探针"改为"复用现有 SkyWalking（公司基础镜像已内置）+ 按需触发 profiling task"；java-analyzer 聚焦于 SkyWalking 给不了的字节码静态分析与代码行关联；arthas 降为 P1 可选补充

---

## 目录

1. [设计目标与范围](#1-设计目标与范围)
2. [核心思路：运行时 + 字节码双源分析](#2-核心思路运行时--字节码双源分析)
3. [运行时观测：复用 SkyWalking](#3-运行时观测复用-skywalking)
4. [运行时数据获取](#4-运行时数据获取)
5. [部署包静态分析](#5-部署包静态分析)
6. [运行时↔代码映射](#6-运行时代码映射)
7. [代码层面可用性诊断](#7-代码层面可用性诊断)
8. [与演练时序的关联](#8-与演练时序的关联)
9. [gRPC 接口与事件](#9-grpc-接口与事件)
10. [数据模型](#10-数据模型)
11. [性能与安全](#11-性能与安全)
12. [部署](#12-部署)
13. [开发任务拆解](#13-开发任务拆解)
14. [测试策略](#14-测试策略)

---

## 1. 设计目标与范围

`java-analyzer` 是 SRE 健身房的运行时分析服务，对**演练中的 Java 微服务**复用现有 SkyWalking 做运行时观测，并结合部署时留存的包/字节码，从**代码层面**分析可用性设计问题，给出能定位到类/方法/行的改进建议。

它与通用 `analyzer`（基于 Metrics/Trace/Logs 的黑盒分析）互补：analyzer 看"系统表现出什么症状"，java-analyzer 看"代码里哪一行导致了这个症状"。

> **v1.1 关键前提**：公司基础镜像已内置封装好的 SkyWalking（新版 10.x），所有 Java 应用运行时即在上报观测数据。因此 java-analyzer **不再自己注入探针**，而是复用 SkyWalking——避免双探针（SkyWalking 与 Arthas 都基于 JVM Instrumentation 做字节码增强）冲突，且演练观测口径与生产一致。

### 1.1 核心目标

- 复用 SkyWalking 对演练 Java 应用做运行时观测：方法级耗时、调用链、线程栈、CPU/锁/内存分配（async-profiler）
- 在演练关键时刻（故障注入时）**按需自动触发** SkyWalking profiling task，而非靠人在 UI 点
- 用部署包字节码做静态分析，识别 SkyWalking 给不了的代码缺陷模式（无超时、同步阻塞、资源未释放等）
- 把 SkyWalking 的运行时数据关联到具体代码位置（类→方法→行），结合演练时序给出代码级改进建议

### 1.2 范围边界（第一期）

**只做 Java**。第一期不支持 Go/Python/Node 等其他语言的运行时分析——它们走通用 analyzer 的黑盒路径。Java 因为有现成的 SkyWalking 观测 + 成熟字节码生态（ByteBuddy/ASM），最适合做深度代码级分析。

**本服务负责**：触发与拉取 SkyWalking profiling 数据、字节码静态分析、运行时↔代码映射、代码级诊断。

**本服务不负责**：部署 / 运维 SkyWalking（基础设施已有）、注入探针（复用现有 SkyWalking agent）、通用指标分析（analyzer）、故障注入（chaos-runner）、压测（load-runner）。

### 1.3 关键设计决策

- **复用 SkyWalking，不自封探针**：公司基础镜像已内置 SkyWalking agent，运行时观测零接入成本。避免再注入 arthas 造成双字节码增强冲突。
- **java-analyzer 是数据消费方 + 代码关联方**，不是探针提供方：运行时数据从 SkyWalking OAP 取（GraphQL query），自己专注做 SkyWalking 给不了的字节码静态分析与代码行关联。
- **按需触发 profiling**：SkyWalking 的 profiling task 是按需下发的；java-analyzer 在订阅到故障注入事件时，经 OAP 的 `createAsyncProfilerTask` / `createProfileTask` 自动建任务，故障恢复后停止。
- 静态分析输入是**部署时留存的部署包**（jar/class），保留调试信息（`-g`）可定位到行号。
- arthas 的实时方法入参/返回观测（SkyWalking 给不了）降为 P1 可选补充，按需临时 attach、用完即卸。

---

## 2. 核心思路：运行时 + 字节码双源分析

单看运行时数据只知道"哪个方法慢"，单看代码只是静态推测；两者结合才能给出有运行时证据支撑的代码级结论。

| 数据源 | 提供什么 | 局限 |
|--------|---------|------|
| 运行时（SkyWalking） | 真实的方法耗时、调用链、线程栈、CPU/锁/内存分配（async-profiler）、火焰图（可到行） | 不知道代码为什么这么写；采样间隔有下限（极短方法采不到） |
| 静态（字节码） | 代码结构、是否设超时、是否同步调用、异常处理 | 不知道实际是否触发 |
| 两者关联 | "这个方法在故障注入时阻塞 3s，因为它的字节码里调用了无超时的同步方法" | —— |

诊断 = 运行时证据（这里慢/阻塞了）+ 代码定位（在这个方法这一行）+ 缺陷模式（因为没设超时）+ 演练上下文（在注入支付延迟时发生）。

---

## 3. 运行时观测：复用 SkyWalking

SkyWalking（新版 10.x）已在公司基础镜像中，Java 应用运行时即在上报。java-analyzer 复用它，不再自注入探针。

### 3.1 为什么复用 SkyWalking 而非自封 arthas-core

| 维度 | 复用 SkyWalking（采纳） | 自封 arthas-core（放弃） |
|------|------------------------|--------------------------|
| 探针冲突 | 无——只用现有 agent | 与 SkyWalking 双字节码增强，可能冲突/开销翻倍 |
| 接入成本 | 零——基础镜像已带 | 需注入 sidecar 并 attach |
| 观测口径 | 与生产一致 | 引入生产没有的变量 |
| 能力覆盖 | 方法耗时/调用链/线程栈/CPU/锁/内存（async-profiler）、火焰图可到行 | 类似，但需自己实现 |
| 数据获取 | OAP 的 GraphQL query API | 自建上报通道 |

SkyWalking 自带 in-process profiling（tracing profiling + async-profiler）。async-profiler 低开销采样、无 safepoint bias，采集 CPU/WALL/LOCK/ALLOC 事件并以 JFR 上传 OAP，最终渲染火焰图可定位到具体业务代码行——这正是 java-analyzer 需要的运行时证据。

### 3.2 对接 SkyWalking OAP

java-analyzer 通过 OAP 的 GraphQL Query Protocol 程序化触发与查询 profiling，不依赖人在 UI 操作。

| 操作 | OAP GraphQL 接口 | 用途 |
|------|------------------|------|
| 创建 async-profiler 任务 | `createAsyncProfilerTask` | 故障注入时按需触发 CPU/锁/内存采样 |
| 创建 tracing profiling 任务 | `createProfileTask` | 针对特定端点的方法级栈采样 |
| 查任务进度 | `queryAsyncProfilerTaskProgress` | 等待采样完成 |
| 查分析结果（火焰图） | `queryAsyncProfilerAnalyze` | 拿到可定位到行的热点 |
| 查 trace / 指标 | 标准 query（trace、metrics） | 方法耗时、调用链、依赖 |

```graphql
# 触发 async-profiler 任务（示意）
mutation {
  createAsyncProfilerTask(asyncProfilerTaskCreationRequest: {
    serviceId: "...",
    serviceInstanceIds: ["..."],
    duration: 120,                    # 与故障原子持续时间对齐
    events: [CPU, LOCK, ALLOC]
  }) { id errorReason }
}
```

### 3.3 按需触发：与演练时序对齐

SkyWalking profiling 是按需任务，java-analyzer 在演练关键时刻自动触发：

```
订阅 drill.executing  → 准备：解析目标 service/instance 在 SkyWalking 的 ID
订阅 chaos.injected   → 触发：createAsyncProfilerTask(duration = 故障 duration)
                              （让采样窗口覆盖故障生效期）
订阅 chaos.recovered  → 收尾：等任务完成，queryAsyncProfilerAnalyze 拉火焰图
订阅 drill.finished   → 分析：结合字节码做代码级诊断
```

> 这样采样窗口精准对齐"故障生效期"，拿到的火焰图/慢方法就是故障触发下的真实表现，而非全程无差别采样。

### 3.4 能力覆盖与 gap

| 需要的运行时能力 | SkyWalking 是否提供 | 说明 |
|------------------|---------------------|------|
| 方法级耗时、调用链 | 是（trace/segment） | 直接查 |
| 线程栈快照 | 是（tracing profiling） | 采样间隔有下限，极短方法采不到 |
| CPU/锁/内存热点、火焰图 | 是（async-profiler，10.x） | 可定位到行 |
| 慢方法定位 | 是 | profiling 结果直接到方法/行 |
| 方法入参/返回值（单次调用具体值） | 否 | 见 P1 arthas 补充（§13 里程碑 4） |

**唯一 gap 是"抓单次调用的具体入参/返回值"**（arthas 的 `watch`）。SkyWalking 是统计采样，看不到单次具体值。第一期不需要——故障演练靠方法耗时 + 线程栈 + 火焰图 + 代码关联已足够定位问题。确有需要时按 P1 临时 attach arthas。

## 4. 运行时数据获取

### 4.1 获取内容（来自 SkyWalking）

演练期间，java-analyzer 从 SkyWalking OAP 拉取：

| 类别 | 数据项 | SkyWalking 来源 |
|------|--------|-----------------|
| 方法级 | 关键方法耗时、调用次数 | trace / profiling |
| 调用链 | 慢调用完整链路、跨服务耗时归因 | trace segment |
| 线程/热点 | CPU/锁/内存热点、火焰图（可到行） | async-profiler 分析结果 |
| 方法栈 | 慢端点的方法级栈快照 | tracing profiling |

### 4.2 按需聚焦：profiling 任务参数

不全局开 profiling（有开销），而是由 Agent 根据演练场景设定任务参数：

```
演练场景：验证支付依赖变慢时订单链路降级
  → java-analyzer 创建 profiling task：
      - 目标 service/instance：order-service 的演练实例
      - 端点：下单相关端点（聚焦，非全量）
      - 事件：CPU + LOCK（关注阻塞与锁竞争）
      - duration：对齐故障原子持续时间
  → 采样窗口覆盖故障期，开销可控
```

### 4.3 数据获取方式

- profiling：触发任务 → 轮询 `queryAsyncProfilerTaskProgress` 等完成 → `queryAsyncProfilerAnalyze` 拉火焰图
- trace/指标：按演练时间窗口 + service 过滤查询
- 所有查询经 OAP GraphQL，java-analyzer 不直连应用、不自建上报通道

## 5. 部署包静态分析

### 5.1 输入：部署时留存的包

要做代码层面分析，必须有代码或字节码。利用项目**部署时的包**：

```
部署流程中，java-analyzer 留存：
  - 应用 jar（含 .class 字节码）
  - 编译时保留调试信息（javac -g），字节码含 LineNumberTable，可定位到行
  - 可选：源码（若 CI 提供），定位更精确
留存位置：对象存储，按 service+version 索引
```

> **关键**：要求 CI 编译时带 `-g`（保留行号和局部变量表）。否则只能定位到方法，无法到行。这是接入的前置条件，需在接入文档里明确。

### 5.2 静态分析能力

用 ASM/ByteBuddy 解析字节码，或反编译后用 AST 分析，识别代码缺陷模式：

| 缺陷模式 | 字节码/代码特征 | 关联的可用性问题 |
|---------|----------------|-----------------|
| 无超时的远程调用 | HTTP/RPC 客户端调用未设 timeout | 依赖慢时无限等待，线程耗尽 |
| 同步阻塞调用 | 在请求线程内同步调用慢依赖 | 无隔离，一个慢依赖拖垮整体 |
| 重试无退避 | 循环重试无 backoff/jitter | 故障时重试风暴放大流量 |
| 资源未释放 | 流/连接未在 finally 关闭 | 故障下资源泄漏 |
| 无熔断保护 | 关键依赖调用未包熔断器 | 依赖故障直接穿透 |
| 缓存无空值保护 | 缓存未命中直接打库无保护 | 缓存失效击穿 |
| 非幂等写 | 写操作无幂等键校验 | 重试导致重复写 |
| 异常吞噬 | catch 块为空或仅打日志 | 故障被掩盖，难以发现 |

### 5.3 静态分析的定位

静态分析单独看是"可疑点"列表（可能有误报），必须与运行时数据交叉验证才下结论——见下一章。

---

## 6. 运行时↔代码映射

这是双源分析的关键：把"运行时观察到的现象"对齐到"字节码里的具体位置"。

### 6.1 映射链路

```
运行时慢方法：com.shop.order.OrderService.createOrder 耗时 P99=3200ms
        │ 按全限定方法名匹配
        ▼
字节码定位：OrderService.class → createOrder 方法
        │ 读 LineNumberTable
        ▼
行号定位：第 142 行调用 paymentClient.charge()
        │ 静态分析该行
        ▼
缺陷确认：paymentClient.charge() 未设 timeout（字节码无 timeout 设置调用）
        │ 结合运行时
        ▼
结论：createOrder 在第 142 行同步调用无超时的 payment，
      故障注入时阻塞 3.2s，导致订单线程池耗尽
```

### 6.2 交叉验证消除误报

静态分析报"第 142 行无超时" + 运行时确认"该方法在故障注入时确实阻塞" = 高置信问题。
静态分析报"无超时"但运行时该方法从未慢 = 低优先级（可能依赖本身够快），降级提示。

这样把静态的"可能问题"用运行时证据过滤为"实际问题"，大幅减少噪音。

---

## 7. 代码层面可用性诊断

### 7.1 诊断流程

```
1. 收集本次演练的运行时数据 + 关联的部署包字节码
2. 运行时↔代码映射，定位热点/异常方法到具体代码行
3. 对这些位置做静态缺陷模式匹配
4. 交叉验证（运行时证据 + 静态缺陷）筛出高置信问题
5. 调 LLM，结合演练上下文（注入了什么故障原子）生成诊断
6. 输出代码级报告
```

### 7.2 LLM 诊断输入

```
系统提示（诊断 Agent）：
你是资深 Java 性能与可用性专家。给定运行时证据和代码定位，诊断可用性设计问题。

演练场景：{scenario.name}
故障原子注入：{注入了 payment-service 3500ms 延迟}

运行时证据：
- OrderService.createOrder P99 从 80ms 升至 3200ms（故障注入后）
- 订单线程池活跃线程数打满（200/200），队列积压
- 无熔断触发记录

代码定位：
- createOrder 第 142 行：paymentClient.charge() 同步调用
- 字节码分析：该调用未设置 timeout，未包裹熔断器

请输出 JSON：
- issue: 问题描述
- evidence: 运行时证据
- code_location: { class, method, line }
- root_cause: 代码层面根因
- recommendation: 具体改法（含代码示例）
- severity
```

### 7.3 诊断报告示例

```json
{
  "issue": "订单创建同步调用无超时的支付接口，依赖变慢时线程池耗尽",
  "evidence": "故障注入 payment 3.5s 延迟后，createOrder P99 升至 3200ms，订单线程池 200/200 打满，队列积压，无熔断触发",
  "code_location": { "class": "com.shop.order.OrderService", "method": "createOrder", "line": 142 },
  "root_cause": "第 142 行 paymentClient.charge() 为同步调用且未设超时，也未包裹熔断器。支付变慢时请求线程被长时间占用，迅速耗尽线程池。",
  "recommendation": "1) 为 paymentClient 设置 connectTimeout/readTimeout（建议 ≤ 1s）；2) 用 Resilience4j 包裹 charge() 调用，配置熔断与舱壁隔离；3) 考虑异步化或降级返回。示例：\n  @CircuitBreaker(name=\"payment\", fallbackMethod=\"chargeFallback\")\n  @TimeLimiter(name=\"payment\")\n  public CompletableFuture<Result> charge(...) {...}",
  "severity": "high"
}
```

---

## 8. 与演练时序的关联

诊断必须结合"故障原子在什么时刻注入"才有因果意义。

### 8.1 时间线对齐

java-analyzer 订阅事件，拿到演练时间线上的关键时刻：

| 事件 | 来源 | 用途 |
|------|------|------|
| `chaos.injected` | chaos-runner | 故障原子注入时刻 → 对齐运行时数据突变点 |
| `chaos.recovered` | chaos-runner | 故障恢复时刻 → 验证恢复后是否回正 |
| `loadtest.started` | load-runner | 压测起点 → 区分压力 vs 故障的影响 |
| `drill.finished` | orchestrator | 触发分析 |

### 8.2 因果归因

```
时间线：
  T0  压测开始（基线）         → createOrder P99 = 80ms
  T1  注入 payment 延迟 3.5s   → createOrder P99 飙升至 3200ms ← 突变点对齐故障注入
  T2  线程池打满              → 证明无隔离
  T3  故障恢复               → P99 回落 ← 验证因果
结论：createOrder 的劣化由 payment 延迟直接导致，且无熔断/隔离保护
```

时间线突变点与故障注入时刻对齐，是"代码缺陷被这个故障触发"的有力证据。

---

## 9. gRPC 接口与事件

```protobuf
service JavaAnalyzer {
  rpc PrepareAnalysis(PrepareRequest) returns (PrepareResponse);     // 演练开始，解析 SkyWalking service/instance ID
  rpc TriggerProfiling(ProfilingRequest) returns (ProfilingResponse); // 故障注入时按需触发 SkyWalking profiling task
  rpc Analyze(AnalyzeRequest) returns (AnalyzeResponse);             // 触发分析，出报告
  rpc GetReport(ReportRequest) returns (CodeLevelReport);
}

message PrepareRequest {
  string drill_id          = 1;
  string target_namespace  = 2;
  string service           = 3;   // 业务服务名（用于在 SkyWalking 解析 serviceId）
  string version           = 4;   // 用于定位部署包
}

message PrepareResponse {
  string sw_service_id      = 1;  // SkyWalking 中的 serviceId
  repeated string sw_instance_ids = 2; // 演练实例的 instanceId
}

message ProfilingRequest {
  string drill_id     = 1;
  int32  duration_seconds = 2;     // 对齐故障原子持续时间
  repeated string events  = 3;     // CPU / LOCK / ALLOC 等
  repeated string endpoints = 4;   // 聚焦端点（非全量）
}

message ProfilingResponse {
  string sw_task_id   = 1;         // SkyWalking profiling task ID
  string status       = 2;
}
```

### 9.1 事件交互

| 事件 | 方向 | 用途 |
|------|------|------|
| `drill.executing` | 订阅 | 演练开始，解析 SkyWalking service/instance ID |
| `chaos.injected` | 订阅 | 故障注入时触发 SkyWalking profiling task，对齐故障时刻 |
| `chaos.recovered` | 订阅 | 故障恢复，等任务完成拉取火焰图 |
| `drill.finished` | 订阅 | 触发分析 |
| `java_analysis.completed` | 发布 | 报告完成，通知 orchestrator/知识库 |

---

## 10. 数据模型

```sql
CREATE TABLE java_analyses (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id      VARCHAR(64) NOT NULL,
    service       VARCHAR(128) NOT NULL,
    version       VARCHAR(64),
    package_ref   VARCHAR(256),           -- 部署包在对象存储位置
    observe_config JSONB,                 -- 本次观测配置
    findings      JSONB,                  -- 诊断结果（问题列表）
    phase         VARCHAR(16),            -- Attached/Observing/Analyzing/Finished
    created_at    TIMESTAMPTZ DEFAULT now(),
    finished_at   TIMESTAMPTZ
);

CREATE TABLE deploy_packages (            -- 部署包索引
    service     VARCHAR(128) NOT NULL,
    version     VARCHAR(64)  NOT NULL,
    package_ref VARCHAR(256) NOT NULL,    -- 对象存储位置
    has_debug_info BOOLEAN,               -- 是否含行号信息
    uploaded_at TIMESTAMPTZ DEFAULT now(),
    PRIMARY KEY (service, version)
);
```

---

## 11. 性能与安全

### 11.1 性能保护

复用 SkyWalking 后，运行时观测开销由 SkyWalking 承担（生产本就在跑），java-analyzer 只是触发 profiling task 和拉数据。需控制的是 profiling 任务本身的开销：

- 按需触发，不常开 profiling；任务 duration 对齐故障期，不长跑
- 聚焦端点，不对全部端点开 profiling
- async-profiler 本身低开销采样（无 safepoint bias）
- profiling 任务并发数受 SkyWalking agent 配置限制（profile.max_parallel），不超量触发
- 任务完成即结束，不残留

### 11.2 安全

- profiling 任务只针对演练 Namespace 的 service/instance（解析 SkyWalking ID 时按演练实例过滤）
- java-analyzer 调 OAP 需鉴权；不直接 attach 任何 JVM
- profiling 数据（火焰图/栈）经 OAP，不含单次调用的具体业务数据；演练用脱敏种子数据
- 部署包可能含敏感逻辑 → 留存加密，访问审计
- 分析产生的中间数据演练后清理，不长期留存

---

## 12. 部署

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: java-analyzer
  namespace: sre-gym-system
spec:
  replicas: 2
  template:
    spec:
      serviceAccountName: java-analyzer
      priorityClassName: system-cluster-critical
      containers:
        - name: java-analyzer
          image: <private-registry>/sre-gym/java-analyzer:v1.0
          env:
            - { name: PACKAGE_STORE, value: "s3://sre-gym-packages" }
            - { name: SW_OAP_GRAPHQL, value: "http://oap.skywalking:12800/graphql" }
            - { name: MAX_PROFILING_ENDPOINTS, value: "10" }
```

> 不再需要探针 sidecar——SkyWalking agent 已在业务基础镜像中。java-analyzer 只需能访问 SkyWalking OAP 的 GraphQL 端点。

---

## 13. 开发任务拆解

### 里程碑 1：对接 SkyWalking + profiling 触发（约 2 周）

- 对接 SkyWalking OAP GraphQL（查 service/instance、trace）
- 按需触发 profiling：createAsyncProfilerTask / createProfileTask
- 任务进度轮询 + 火焰图结果拉取（queryAsyncProfilerAnalyze）
- 与演练时序对齐（订阅 chaos.injected/recovered）
- PrepareAnalysis / TriggerProfiling 接口

**验收**：演练故障注入时能自动触发 SkyWalking profiling，故障期采样，恢复后拉到火焰图/慢方法数据。

### 里程碑 2：静态分析 + 映射（约 2.5 周）

- 部署包留存与索引（要求 -g 调试信息）
- 字节码静态分析（ASM）：缺陷模式匹配（前 4 种）
- 运行时↔代码映射（SkyWalking 方法/火焰图 → class → 行号）
- 交叉验证逻辑

**验收**：给定 SkyWalking 运行时数据 + 部署包，能把慢方法定位到代码行，并匹配出缺陷模式。

### 里程碑 3：诊断 + 时序关联（约 1.5 周）

- 时间线对齐（profiling 窗口 vs 故障注入时刻）
- LLM 诊断（接 agent-gateway）
- 代码级报告输出
- java_analysis.completed 事件，归档知识库

**验收**：演练结束能产出定位到类/方法/行的诊断报告，含运行时证据和改进建议，与故障注入时刻因果对齐。

### 里程碑 4（P1）：扩展缺陷模式 + arthas 补充

- 补全剩余缺陷模式（资源泄漏、幂等、异常吞噬等）
- arthas 临时 attach（仅当需要抓单次调用入参/返回值时，按需 attach、用完即卸）
- 自研 ByteBuddy 增强（更细粒度观测，谨慎评估与 SkyWalking 的兼容）

---

## 14. 测试策略

- 单元：字节码缺陷模式匹配（构造含/不含超时的 class 验证识别）、映射逻辑、GraphQL 请求构造
- 集成（kind）：部署带 SkyWalking 的 Java demo（故意写同步无超时调用），跑演练，验证能触发 profiling、拉到数据、定位到那一行并给建议
- 兼容：验证不引入第二个字节码增强探针，SkyWalking agent 正常工作
- 安全：验证 profiling 任务只针对演练实例；分析数据演练后清理
- 准确性：构造若干已知缺陷的 Java 样例，验证诊断命中率和误报率（请 Java 专家评审）

---

## 附录：与其他服务的关系

| 服务 | 关系 |
|------|------|
| SkyWalking OAP | 运行时数据来源，触发/查询 profiling（GraphQL） |
| analyzer（通用） | 互补：analyzer 看黑盒症状，java-analyzer 看代码根因；二者报告合并入演练总报告 |
| chaos-runner | 订阅其 chaos.injected/recovered 做时序对齐与 profiling 触发 |
| load-runner | 订阅其 loadtest.started 区分压力 vs 故障影响 |
| provisioner | 拉起的 Java 应用（基础镜像已含 SkyWalking agent），无需注入探针 |
| drill-orchestrator | 受其 drill.executing/finished 驱动准备与分析 |
| 知识库 | 诊断结果沉淀，供后续演练 Agent 参考 |

---

*文档版本：v1.1（开发实现版）*
*维护团队：SRE 平台工程组*
