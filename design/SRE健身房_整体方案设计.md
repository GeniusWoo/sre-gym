# SRE 健身房 · AI 驱动应用演练平台
## 整体方案设计文档

**版本** v1.0  
**状态** 草稿  
**受众** SRE 团队 / 平台工程团队 / 架构评审

---

## 目录

1. [背景与目标](#1-背景与目标)
2. [整体架构](#2-整体架构)
3. [Agent 智能调度层](#3-agent-智能调度层)
4. [全链路压测模块（JMeter 自动化）](#4-全链路压测模块jmeter-自动化)
5. [故障注入模块（Chaos 工程）](#5-故障注入模块chaos-工程)
6. [演练环境自动化部署](#6-演练环境自动化部署)
   - 6.1 部署策略（K8s + Helm + Operator）
   - 6.6 环境租约生命周期管理
   - 6.7 资源配额与管控
   - 6.8 Docker 镜像拉取管理
7. [中间件沙箱自动配置](#7-中间件沙箱自动配置)
8. [运行态智能分析与建议](#8-运行态智能分析与建议)
9. [安全护栏与管控](#9-安全护栏与管控)
10. [技术选型汇总](#10-技术选型汇总)
11. [分阶段落地路径](#11-分阶段落地路径)

---

## 1. 背景与目标

### 1.1 问题陈述

传统 SRE 演练依赖大量人工介入：手写压测脚本、手动搭建隔离环境、人肉分析报告。这使得演练频率极低（通常每季度一次），难以跟上服务迭代速度，无法在问题上线前发现可用性设计缺陷。

**核心痛点：**

- 环境搭建耗时 1~3 天，演练本身只需 2~4 小时
- JMeter 脚本维护成本高，API 变更后需人工更新
- 故障注入场景单一，缺乏与压测的联动
- 演练结果仅有基础报告，缺乏代码级可用性建议
- 演练结论依赖个人经验，无法系统积累

### 1.2 设计目标

| 目标 | 描述 | 量化指标 |
|------|------|----------|
| 自动化环境搭建 | Agent 驱动从零搭建完整演练环境 | 3~8 分钟内就绪 |
| 压测脚本自动生成 | 从 API 文档或流量录制自动生成 JMeter JMX | 脚本生成准确率 ≥ 90% |
| 故障注入自动化 | Agent 按演练目标自主选择并注入故障 | 覆盖 20+ 故障类型 |
| 智能分析报告 | 基于运行态数据发现可用性设计问题 | 报告含代码级建议 |
| 演练知识沉淀 | 每次演练结果入库，形成知识库 | 支持历史对比分析 |

### 1.3 核心设计原则

- **隔离优先**：每次演练独立 Namespace，绝不污染生产
- **用完即毁**：演练环境随生命周期自动创建和销毁
- **人工审批**：破坏性操作必须经过护栏校验，高风险操作需人工确认
- **LLM 驱动执行，规则引擎守门**：Agent 负责推理和决策，安全护栏负责兜底

---

## 2. 整体架构

### 2.1 四层架构概览

```
┌─────────────────────────────────────────────────────┐
│               用户入口层                              │
│         Web 控制台 / OpenAPI / CLI                   │
└─────────────────────┬───────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────┐
│           Agent 智能调度层（大模型驱动）               │
│  ┌──────────────┐ ┌──────────────┐ ┌─────────────┐  │
│  │ 演练规划 Agent│ │ 压测配置 Agent│ │故障注入 Agent│  │
│  └──────────────┘ └──────────────┘ └─────────────┘  │
│               ┌────────────────┐                    │
│               │ 分析建议 Agent  │                    │
│               └────────────────┘                    │
└─────────────────────┬───────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────┐
│                演练执行层                             │
│  ┌─────────────┐ ┌───────────────┐ ┌─────────────┐  │
│  │JMeter 压测  │ │ 混沌工程引擎   │ │ 可观测性采集 │  │
│  │引擎（分布式）│ │(Chaos Mesh 等)│ │Trace/Metrics│  │
│  └─────────────┘ └───────────────┘ └─────────────┘  │
└─────────────────────┬───────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────┐
│             演练 Namespace（隔离沙箱）                │
│  ┌──────────┐ ┌──────────┐ ┌────────┐ ┌──────────┐  │
│  │ 应用 Pod │ │MySQL 沙箱│ │Redis   │ │Kafka 沙箱│  │
│  └──────────┘ └──────────┘ └────────┘ └──────────┘  │
│  NetworkPolicy（禁止访问生产中间件）                   │
└─────────────────────────────────────────────────────┘
```

### 2.2 数据流

```
用户输入演练目标
        │
        ▼
演练规划 Agent（分析服务拓扑，生成场景）
        │
   ┌────┴────┐
   ▼         ▼
压测配置    环境克隆
Agent       流水线
   │         │
   │    ┌────▼────────────────┐
   │    │ 演练 Namespace 就绪  │
   │    └────────────────────┘
   │         │
   ▼         ▼
JMeter   故障注入 Agent
启动      （Chaos 工具）
   │         │
   └────┬────┘
        ▼
  可观测性数据实时采集
        │
        ▼
  分析建议 Agent
        │
        ▼
  结构化演练报告 + 代码级建议
```

---

## 3. Agent 智能调度层

### 3.1 Agent 框架选型

推荐使用 **LangGraph** 构建有状态的多 Agent 工作流。演练是一个多步骤、有状态的长流程，需要：

- 持久化中间状态（环境搭建中途可恢复）
- Human-in-the-loop 节点（高危操作等待人工确认）
- 条件分支（压测熔断时走异常恢复分支）
- 多 Agent 协作（规划、执行、分析并发）

```python
from langgraph.graph import StateGraph, END
from langgraph.checkpoint.sqlite import SqliteSaver

# 演练状态定义
class DrillState(TypedDict):
    target_service:     str
    drill_goal:         str
    service_topology:   dict
    drill_scenarios:    list[dict]
    env_status:         str          # provisioning / ready / failed
    drill_ns:           str
    jmeter_job_id:      str
    chaos_experiments:  list[str]
    metrics_snapshot:   dict
    analysis_report:    dict
    human_approval:     bool

# 工作流图
workflow = StateGraph(DrillState)
workflow.add_node("plan",      planning_agent)
workflow.add_node("provision", env_provisioning_agent)
workflow.add_node("drill",     drill_execution_agent)
workflow.add_node("analyze",   analysis_agent)
workflow.add_node("approve",   human_approval_node)    # Human-in-the-loop

workflow.add_edge("plan",      "approve")              # 场景确认
workflow.add_edge("approve",   "provision")
workflow.add_edge("provision", "drill")
workflow.add_edge("drill",     "analyze")
workflow.add_edge("analyze",   END)

checkpointer = SqliteSaver.from_conn_string("drills.db")
app = workflow.compile(checkpointer=checkpointer,
                       interrupt_before=["approve"])   # 审批点暂停
```

### 3.2 演练规划 Agent

**职责**：接收演练目标，自动分析服务拓扑，生成演练场景候选列表。

**输入**：服务名称、演练目标（可选）、历史事故记录（可选）

**工作流程**：

1. 从服务注册中心（Nacos / Consul）拉取服务依赖图
2. 识别关键调用链路（按流量权重排序）
3. 结合历史事故记录，推导高风险场景
4. 生成场景候选列表，含目标、预期行为、成功标准

**场景生成示例**：

```python
system_prompt = """
你是一个资深 SRE 专家，负责为服务生成演练场景。
给定服务拓扑和演练目标，生成 3~5 个演练场景，每个场景包含：
- scene_id: 唯一标识
- name: 场景名称
- hypothesis: 稳态假设（正常情况下系统应如何表现）
- fault_type: 故障类型
- target_component: 故障注入目标
- expected_behavior: 预期降级行为
- success_criteria: 成功标准（量化）
- risk_level: low / medium / high

以 JSON 数组格式输出，不要包含任何说明文字。
"""
```

### 3.3 压测配置 Agent

**职责**：自动生成 JMeter JMX 脚本，配置压测参数，驱动引擎启动和后处理分析。

详见第 4 章。

### 3.4 故障注入 Agent

**职责**：按演练编排时序，选择合适的 Chaos 工具，注入故障，监控影响范围，触发自动恢复。

详见第 5 章。

### 3.5 分析建议 Agent

**职责**：消费压测和故障注入期间的运行态遥测数据，识别可用性设计问题，生成代码级建议报告。

详见第 8 章。

---

## 4. 全链路压测模块（JMeter 自动化）

### 4.1 JMeter Agent 化流程

```
输入分析           LLM 生成 JMX       引擎弹性启动
(API Spec /  ──▶  (Function Calling ──▶ (Controller +
 流量录制)          构造工具)             Agent 节点)
                                              │
                                              ▼
                                        实时监控
                                    (TPS / 错误率 / RT)
                                              │
                                     ┌────────▼────────┐
                                     │  自动熔断判定     │
                                     │ 错误率 > 阈值 ?  │
                                     └────────┬────────┘
                                          Yes │ No
                                              ▼
                                        压后智能分析
                                   (LLM 解读聚合报告)
```

### 4.2 JMX 脚本自动生成

压测配置 Agent 使用 **Function Calling** 驱动结构化 JMX 构造器，而不是让 LLM 直接输出 XML 字符串（避免格式错误）。

```python
# JMX 构造工具定义
jmx_tools = [
  {
    "name": "create_thread_group",
    "description": "创建 JMeter 线程组，定义并发用户数和 Ramp-up 策略",
    "input_schema": {
      "properties": {
        "num_threads":     {"type": "integer", "description": "并发线程数（虚拟用户数）"},
        "ramp_up_seconds": {"type": "integer", "description": "达到目标并发的爬坡时间（秒）"},
        "duration_seconds":{"type": "integer", "description": "持续压测时间（秒）"},
        "scheduler":       {"type": "boolean", "description": "是否使用定时调度"}
      }
    }
  },
  {
    "name": "add_http_sampler",
    "description": "添加 HTTP 请求采样器",
    "input_schema": {
      "properties": {
        "name":       {"type": "string"},
        "method":     {"type": "string", "enum": ["GET","POST","PUT","DELETE","PATCH"]},
        "path":       {"type": "string"},
        "body":       {"type": "string", "description": "请求体模板，支持 ${variable} 占位符"},
        "headers":    {"type": "object"},
        "assertions": {"type": "array", "description": "响应断言规则列表"}
      }
    }
  },
  {
    "name": "add_csv_data_set",
    "description": "添加 CSV 参数化数据源，用于用户名/订单号等变量",
    "input_schema": {
      "properties": {
        "filename":   {"type": "string"},
        "variables":  {"type": "array", "items": {"type": "string"}},
        "sharing_mode": {"type": "string", "enum": ["all_threads", "current_thread_group"]}
      }
    }
  }
]
```

**Agent 生成脚本的推理过程**：

```
1. 读取目标服务的 OpenAPI Spec（或流量录制文件）
2. 提取关键接口列表，按业务重要性排序
3. 分析接口间的依赖关系（如 login → create_order → query_order）
4. 构建测试场景：
   - 登录接口 → 获取 token → 保存到变量
   - 核心业务接口（主压测目标）
   - 查询接口（验证数据一致性）
5. 根据 SLA 目标配置断言：
   - 响应时间 P99 ≤ 500ms
   - 错误率 ≤ 0.1%
6. 生成 JMX 文件，校验合法性
```

### 4.3 压测参数智能推导

Agent 根据演练目标自动计算压测参数，无需人工填写：

| 演练目标 | 参数推导逻辑 |
|----------|-------------|
| 验证限流阈值（1000 QPS） | 目标 TPS = 限流阈值 × 1.2，阶梯式加压 |
| 容量摸底 | 从 10% 生产流量梯度加压至系统出现错误，记录临界点 |
| 超时验证 | 恒定 50% 负载，配合故障注入逐步增加依赖延迟 |
| 冷启动验证 | 瞬时注入 100% 负载（无 Ramp-up），观察初始化行为 |

### 4.4 JMeter 引擎弹性启动

```yaml
# JMeter Controller（主节点）
apiVersion: apps/v1
kind: Deployment
metadata:
  name: jmeter-controller
  namespace: sre-gym-engine
spec:
  replicas: 1
  template:
    spec:
      containers:
        - name: jmeter
          image: justb4/jmeter:5.6
          command: ["/bin/sh", "-c"]
          args:
            - >
              jmeter -n
              -t /scripts/$(DRILL_ID).jmx
              -R $(AGENT_IPS)
              -l /results/result.jtl
              -e -o /results/html
              -Jjmeter.save.saveservice.output_format=csv

---
# JMeter Agent（压力节点，按需水平扩展）
apiVersion: apps/v1
kind: Deployment
metadata:
  name: jmeter-agent
  namespace: sre-gym-engine
spec:
  replicas: 3           # Agent 按预估 TPS 动态调整副本数
  template:
    spec:
      containers:
        - name: jmeter-agent
          image: justb4/jmeter:5.6
          command: ["jmeter-server", "-Djava.rmi.server.hostname=$(POD_IP)"]
```

### 4.5 压测自动熔断

```python
class PressureTestMonitor:
    def monitor_loop(self, drill_id: str, thresholds: dict):
        while True:
            metrics = self.prometheus.query_range(
                queries={
                    "error_rate": f'rate(http_requests_total{{status=~"5..",drill="{drill_id}"}}[1m])',
                    "p99_latency": f'histogram_quantile(0.99, http_request_duration_seconds{{drill="{drill_id}"}})',
                    "tps":        f'rate(http_requests_total{{drill="{drill_id}"}}[30s])'
                },
                step="10s"
            )

            # 自动熔断条件
            if metrics["error_rate"] > thresholds.get("max_error_rate", 0.05):
                self.emergency_stop(drill_id, reason=f"错误率 {metrics['error_rate']:.1%} 超限")
                break

            if metrics["p99_latency"] > thresholds.get("max_p99_ms", 5000) / 1000:
                self.emergency_stop(drill_id, reason=f"P99 延迟 {metrics['p99_latency']*1000:.0f}ms 超限")
                break

            time.sleep(10)

    def emergency_stop(self, drill_id: str, reason: str):
        # 1. 停止 JMeter Controller
        self.k8s.scale_deployment("jmeter-controller", replicas=0, namespace="sre-gym-engine")
        # 2. 立即回收所有故障实验
        self.chaos_gateway.recover_all(drill_id)
        # 3. 发送告警
        self.alerting.send(f"[{drill_id}] 演练紧急中止：{reason}")
```

---

## 5. 故障注入模块（Chaos 工程）

### 5.1 开源 Chaos 工具选型

| 工具 | 故障层次 | Agent 接入方式 | 适用场景 |
|------|----------|---------------|----------|
| **Chaos Mesh** | Pod / 网络 / 内核 / 时间 / DNS / HTTP | REST API + CRD | K8s 微服务首选，故障类型最全 |
| **Litmus Chaos** | Pod / Node / 云资源（AWS/GCP） | GraphQL API + CRD | 多云场景，内置实验模板丰富 |
| **Toxiproxy** | TCP 网络层（延迟/限速/丢包/超时） | HTTP REST API | 非 K8s 环境依赖网络故障 |
| **Chaos Monkey** | 实例 / VM 层随机终止 | REST API + 配置驱动 | AWS EC2 高可用验证 |
| **tc / iptables** | OS 网络层（最底层控制） | SSH + Ansible Playbook | 裸机/VM 精细网络控制 |

**推荐组合**：K8s 环境以 **Chaos Mesh** 为主，Toxiproxy 补充非 K8s 依赖的网络故障。

### 5.2 Agent 接入统一架构

所有 Chaos 工具通过统一的 **Chaos 执行网关**接入，Agent 只调用标准化 Function，网关负责路由和安全校验。

```
故障注入 Agent（LLM）
        │ Function Calling
        ▼
Chaos 执行网关
（安全校验 · 参数标准化 · 审批流 · 操作审计）
        │
   ┌────┼────┬──────┬──────┐
   ▼    ▼    ▼      ▼      ▼
Chaos  Litmus Toxiproxy tc/  自定义
Mesh   Chaos            ipta-  脚本
REST   GQL             bles
API    API
```

### 5.3 Function Calling 工具集

```python
chaos_tools = [
  {
    "name": "inject_network_fault",
    "description": "向目标 Pod 注入网络故障，模拟依赖服务超时、丢包、网络分区等场景",
    "input_schema": {
      "type": "object",
      "properties": {
        "target_namespace": {"type": "string"},
        "target_label":     {"type": "string", "description": "如 app=payment-service"},
        "fault_type":       {"type": "string", "enum": ["delay","loss","corrupt","bandwidth","partition"]},
        "delay_ms":         {"type": "integer"},
        "loss_percent":     {"type": "number"},
        "duration_seconds": {"type": "integer"},
        "target_ports":     {"type": "array", "items": {"type": "integer"}}
      },
      "required": ["target_namespace","target_label","fault_type","duration_seconds"]
    }
  },
  {
    "name": "inject_pod_fault",
    "description": "向目标 Pod 注入 Pod 级故障，模拟节点宕机、容器 OOM、进程崩溃",
    "input_schema": {
      "properties": {
        "fault_type": {"type": "string", "enum": ["pod-kill","pod-failure","container-kill"]},
        "kill_mode":  {"type": "string", "enum": ["one","all","fixed-percent"]}
      }
    }
  },
  {
    "name": "inject_stress_fault",
    "description": "向目标 Pod 注入资源压力，模拟 CPU / 内存饱和场景",
    "input_schema": {
      "properties": {
        "stress_type":   {"type": "string", "enum": ["cpu","memory"]},
        "cpu_workers":   {"type": "integer"},
        "memory_bytes":  {"type": "string", "description": "如 256MB"}
      }
    }
  },
  {
    "name": "recover_fault",
    "description": "立即终止并回收指定故障实验",
    "input_schema": {
      "properties": {"experiment_id": {"type": "string"}}
    }
  },
  {
    "name": "get_experiment_status",
    "description": "查询故障实验当前状态和影响范围",
    "input_schema": {
      "properties": {"experiment_id": {"type": "string"}}
    }
  }
]
```

### 5.4 Chaos 执行网关安全护栏

```python
class ChaosGateway:
    def execute(self, tool_name: str, params: dict, context: AgentContext) -> dict:

        # 1. 环境隔离校验
        env = self.resolve_env(params["target_namespace"])
        if env == "production" and not context.has_production_approval:
            raise SafetyViolation("生产环境需要额外人工审批")

        # 2. 演练时间窗口校验
        if not self.in_allowed_window(context.drill_plan.time_window):
            raise SafetyViolation("当前时间不在允许的演练窗口内")

        # 3. 并发故障数量上限
        active = self.get_active_experiments(params["target_namespace"])
        if len(active) >= self.max_concurrent_faults:
            raise SafetyViolation(f"活跃故障数已达上限 {self.max_concurrent_faults}")

        # 4. 故障影响范围上限（防止全量 Pod 被杀）
        if params.get("kill_mode") == "all":
            pod_count = self.count_pods(params["target_label"])
            if pod_count > self.max_killable_pods:
                params["kill_mode"] = "fixed-percent"
                params["kill_percent"] = 30

        # 5. 强制最大持续时间兜底
        max_duration = {"test": 300, "staging": 60, "production": 30}
        params["duration_seconds"] = min(
            params.get("duration_seconds", 60),
            max_duration.get(env, 60)
        )

        # 6. 操作审计落库
        self.audit_log(tool_name, params, context)

        # 7. 分发到对应 Adapter
        return self.adapters[self.route(tool_name)].execute(tool_name, params)
```

### 5.5 Chaos Mesh Adapter 实现

```python
class ChaosMeshAdapter:
    def inject_network_fault(self, params: dict) -> dict:
        label_key, label_val = params["target_label"].split("=", 1)
        chaos_obj = {
            "apiVersion": "chaos-mesh.org/v1alpha1",
            "kind": "NetworkChaos",
            "metadata": {
                "name": f"drill-{uuid4().hex[:8]}",
                "namespace": params["target_namespace"]
            },
            "spec": {
                "action":   params["fault_type"],
                "mode":     "all",
                "selector": {"labelSelectors": {label_key: label_val}},
                "duration": f"{params['duration_seconds']}s",
                "delay": {
                    "latency": f"{params.get('delay_ms', 100)}ms",
                    "jitter":  "10ms",
                    "correlation": "50"
                }
            }
        }
        resp = self.k8s_custom_api.create_namespaced_custom_object(
            group="chaos-mesh.org", version="v1alpha1",
            namespace=params["target_namespace"],
            plural="networkchaos", body=chaos_obj
        )
        return {"experiment_id": resp["metadata"]["name"], "status": "injected"}
```

### 5.6 典型演练推理示例

```
演练目标：验证订单服务在支付服务响应慢时的降级行为

Agent 推理链：
  → 支付服务配置的超时时间是 3000ms（从配置中心读取）
  → 先注入 500ms 延迟观察基线行为
  → 若订单服务正常，梯度升至 3500ms 触发超时
  → 同时监控熔断状态和 fallback 接口调用量

Agent 调用序列：
  1. inject_network_fault({target: "payment-service", delay_ms: 500, duration: 120})
  2. [等待 30s，查询 Prometheus 指标]
  3. 发现错误率 < 1%，熔断未触发（符合预期）
  4. inject_network_fault({target: "payment-service", delay_ms: 3500, duration: 120})
  5. [等待 30s，查询 Prometheus 指标]
  6. 发现熔断触发，fallback 接口调用量上升（降级生效）
  7. 但同时发现：payment-service 流量放大 2.3 倍（重试未停止）
  8. recover_fault({experiment_id: "drill-a3f2c1"})

Agent 分析输出：
  "发现重试策略缺陷：熔断触发后重试未停止，导致被依赖方流量被放大
   建议：在熔断 OPEN 状态下禁用重试，或设置退避时间 > 熔断恢复窗口"
```

---

## 6. 演练环境自动化部署

### 6.1 部署策略：Kubernetes + Helm + Operator

环境编排采用 **Kubernetes + Helm + Operator** 模式，这是云原生环境拉起的事实标准，天然支持多租户隔离，且主流中间件都有成熟 Operator。

**职责边界（重要）**：Helm 与 Operator 不是并列关系，而是分工：

| 组件 | 负责 | 说明 |
|------|------|------|
| **Operator** | 有状态中间件 | MySQL / Kafka / Redis 等。这些有复杂生命周期（主从切换、备份、扩缩容），必须由 Operator 管理，才具备故障自愈能力 |
| **Helm** | 无状态应用 + 简单组件 | 被演练的业务应用本身、WireMock 等。用 Helm Chart 标准化部署 |
| **CRD + Controller** | 环境租约生命周期 | 见 6.6 节，管理环境的创建、空闲、保留、回收 |

> **避坑提示**：不要用 Helm 直接拉 Kafka / MySQL 这类有状态服务。Helm Chart 拉起的 StatefulSet 没有故障自愈能力，演练时一注入故障就可能起不来，反而破坏演练本身。有状态中间件一律走 Operator。

**Operator 选型对照表**（务必使用正确的 Operator）：

| 中间件 | 推荐 Operator | 备注 |
|--------|--------------|------|
| MySQL | Oracle MySQL Operator / Percona PXC Operator | **注意：CloudNativePG 是 PostgreSQL 的，不能拉 MySQL** |
| PostgreSQL | CloudNativePG | PG 首选 |
| Kafka | Strimzi | CNCF，最成熟 |
| Redis | Redis Operator (spotahome/OT-Container-Kit) / Dragonfly Operator | - |
| MongoDB | MongoDB Community Operator | - |
| RabbitMQ | RabbitMQ Cluster Operator | 官方 |
| Elasticsearch | ECK (Elastic Cloud on K8s) | 官方 |
| ZooKeeper / Nacos | 社区 Operator | 注册中心 |

**关于 Terraform / Pulumi 的定位**：如果中间件全部跑在 K8s 集群内（Operator 拉 Pod），**不需要 Terraform**——Operator + CRD 就够了。Terraform / Pulumi 仅在需要云厂商**托管的集群外资源**（RDS、MSK、ElastiCache 等）时才有价值。对演练场景，集群内 Pod 化的中间件更轻量、更快、更便于故障注入，建议作为默认；Terraform 仅作为"需要高仿真托管中间件"时的可选路径。

**基本属性**：

- **命名规范**：`drill-{service_name}-{timestamp}-{random_id}`
- **隔离粒度**：Namespace per environment（一个环境一个 Namespace）
- **生命周期**：由 `DrillEnvironment` CRD 管理租约，支持用完即毁、空闲保留、永久驻留三种策略（见 6.6）
- **资源配额**：每个 Namespace 强制 ResourceQuota + 低优先级 PriorityClass（见 6.7）
- **网络隔离**：NetworkPolicy 严格限制出口，禁止访问生产中间件

### 6.2 环境克隆流水线（6 步，3~8 分钟完成）

```
① 拓扑发现          ② 规格推导          ③ 基础设施生成
(服务注册中心 /  ──▶ (按流量比例缩容) ──▶ (Helm values /
 配置中心快照)       (生产 1/4~1/8)       TF plan apply)
                                               │
   ⑥ 健康验证    ⑤ 配置注入           ④ 数据初始化
(Readiness 探针 ◀── (ConfigMap /    ◀── (Schema 同步 /
  + 冒烟测试)         Secret 替换)        脱敏种子)
       │
       ▼
  演练环境就绪
```

### 6.3 拓扑发现实现

```python
class TopologyDiscovery:
    def discover(self, service_name: str) -> ServiceTopology:

        # 1. 从 Nacos / Consul 获取服务依赖列表
        dependencies = self.registry_client.get_dependencies(service_name)

        # 2. 从配置中心读取每个依赖的连接配置
        middleware_configs = {}
        for dep in dependencies:
            if dep.type in ["mysql","redis","kafka","elasticsearch","mongodb"]:
                config = self.config_center.get_config(service_name, dep.name)
                middleware_configs[dep.name] = MiddlewareSpec(
                    type=dep.type,
                    prod_host=self.extract_host(config),
                    prod_version=self.query_prod_version(dep.name),
                    database_name=self.extract_db(config),
                    # ... 其他参数
                )

        # 3. 识别外部 HTTP 依赖（需要 Mock）
        external_deps = self.trace_client.get_external_calls(service_name, days=7)

        return ServiceTopology(
            service=service_name,
            middleware=middleware_configs,
            external_http=external_deps,
            upstream_services=dependencies
        )
```

### 6.4 NetworkPolicy 自动生成

```yaml
# 每个演练 Namespace 自动应用以下策略
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: drill-isolation
  namespace: drill-{DRILL_ID}  # 自动替换
spec:
  podSelector: {}
  policyTypes: [Egress, Ingress]
  egress:
    # 仅允许访问本演练 Namespace 内的沙箱
    - to:
        - namespaceSelector:
            matchLabels:
              drill-id: "{DRILL_ID}"
    # 允许访问可观测性组件
    - to:
        - namespaceSelector:
            matchLabels:
              name: monitoring
    # 允许 DNS 解析
    - ports:
        - protocol: UDP
          port: 53
  ingress:
    # 仅允许压测引擎和 Chaos 工具入向流量
    - from:
        - namespaceSelector:
            matchLabels:
              name: sre-gym-engine
```

### 6.5 演练环境生命周期管理

```python
class DrillEnvironmentLifecycle:

    def create(self, drill_id: str, topology: ServiceTopology) -> str:
        ns = f"drill-{drill_id}"
        self.k8s.create_namespace(ns, labels={"drill-id": drill_id, "managed-by": "sre-gym"})
        self.k8s.apply_resource_quota(ns, cpu="8", memory="16Gi", pods="50")
        self.k8s.apply_network_policy(ns, self.gen_network_policy(drill_id))
        return ns

    def teardown(self, drill_id: str):
        ns = f"drill-{drill_id}"

        # 1. 导出可观测性快照存档
        self.export_metrics_snapshot(ns, drill_id)
        self.archive_traces(drill_id)

        # 2. 删除 Namespace（K8s 级联删除所有资源）
        self.k8s.delete_namespace(ns)

        # 3. 清理独立 VM 资源（如有）
        self.terraform.destroy(drill_id)

        # 4. 记录资源消耗供成本分析
        self.record_resource_usage(drill_id)
```

### 6.6 环境租约生命周期管理

健身房中可能同时有多个应用在"训练"，且每个应用对环境的处置策略不同——有的用完即释放，有的希望保留以便反复演练。因此环境不是"一次性用完即毁"，而是一个有**租约（Lease）**的长生命周期资源，需要显式的生命周期管理层。

仅靠 Namespace 隔离解决的是"互不干扰"，解决不了"谁的环境、活多久、何时回收"。为此引入 `DrillEnvironment` CRD，用 Kubernetes 声明式机制管理租约，配合一个轻量 Controller 做自动回收。

**环境状态机**：

```
Provisioning ──▶ Active ──▶ Idle ──┬──▶ Retained（保留，缩容驻留）──▶（复用）──▶ Active
（Operator      （演练     （TTL    │
 拉起中间件）     进行中）   倒计时）  └──▶ Terminating（归档 + 级联删除）

  说明：
  - Idle 状态可被再次演练唤醒，回到 Active
  - Retained 状态把有状态中间件缩容到 0，保留 PVC 数据，成本接近 0
  - TTL 到期未续约且未 pin → 按策略自动回收
  - 应用可随时手动释放或申请保留
```

**DrillEnvironment CRD 定义**：

```yaml
apiVersion: sre-gym.io/v1
kind: DrillEnvironment
metadata:
  name: order-service-env
  namespace: drill-order-service-a3f2
spec:
  owner: team-order                    # 归属应用 / 团队
  middleware:                          # 声明需要的中间件
    - type: mysql
      version: "8.0"
    - type: kafka
      version: "3.6"
    - type: redis
      version: "7.2"
  lifecycle:
    policy: retain-on-idle             # auto-release | retain-on-idle | pinned
    ttl: 72h                           # 空闲多久后回收（pinned 时忽略）
    pinned: false                      # 应用置 true 则永不自动回收
status:
  phase: Active                        # Provisioning/Active/Idle/Retained/Terminating
  lastActiveAt: "2025-06-02T10:30:00Z"
  middlewareReady: true
  costEstimate: "¥4.2/小时"
```

**三种生命周期策略**（应用自主选择）：

| 策略 | 行为 | 适用场景 |
|------|------|---------|
| `auto-release` | 演练结束即回收 | 一次性验证，用完即毁 |
| `retain-on-idle` | 空闲到 TTL 后回收，期间缩容驻留 | 迭代调试，反复演练 |
| `pinned` | 永不自动回收，直到手动删除 | 长期基线环境，团队共享 |

**回收 Controller 核心逻辑**：

```python
class LeaseReconciler:
    """周期性 reconcile 所有 DrillEnvironment，执行回收策略"""

    def reconcile(self, env: DrillEnvironment):
        # pinned 的环境永不自动回收
        if env.spec.lifecycle.pinned:
            return

        idle_duration = now() - env.status.lastActiveAt

        # 空闲超过 TTL 且策略允许 → 回收
        if idle_duration > env.spec.lifecycle.ttl:
            if env.spec.lifecycle.policy == "auto-release":
                self.terminate(env)
            elif env.spec.lifecycle.policy == "retain-on-idle":
                # 保留但缩容：有状态中间件停掉副本，保留 PVC 数据
                self.scale_down_to_zero(env)   # 成本降到接近 0，数据还在
                env.status.phase = "Retained"

        # 临近回收时提前通知 owner
        elif idle_duration > env.spec.lifecycle.ttl * 0.8:
            self.notify_owner(env, "环境将在 TTL 后回收，如需保留请续约或 pin")
```

**`retain-on-idle` 是省钱关键**：把有状态中间件的 StatefulSet 副本缩到 0，保留 PVC（数据），环境从"运行成本"降到只剩"存储成本"。应用下次演练时，Controller 把副本拉回，数据还在，几十秒即可复用，无需重新走完整的 Schema 同步和数据初始化流程。

### 6.7 资源配额与管控

多应用长期驻留最大的风险是集群资源被逐渐吃光，因此每个演练 Namespace 必须有硬约束。

```yaml
apiVersion: v1
kind: ResourceQuota
metadata:
  name: drill-quota
  namespace: drill-order-service-a3f2
spec:
  hard:
    requests.cpu: "8"
    requests.memory: 16Gi
    limits.cpu: "16"
    limits.memory: 32Gi
    persistentvolumeclaims: "10"
    count/drillenvironments.sre-gym.io: "1"   # 每个 Namespace 只能有一个环境
---
apiVersion: scheduling.k8s.io/v1
kind: PriorityClass
metadata:
  name: drill-low-priority           # 演练环境用低优先级
value: 100                           # 集群资源紧张时，演练 Pod 优先被驱逐
```

**集群级总量看板**应展示：

- 所有 `Retained` 环境占用的资源总量
- 各团队配额使用率
- 长期 `pinned` 但很久未演练的环境（提醒清理）
- 各环境的成本估算与累计成本

### 6.8 Docker 镜像拉取管理

健身房集群整体网络属性是统一的——**要么整个集群可连公网（DockerHub / quay.io），要么整个集群完全隔离（只能用私有镜像仓）**。因此"能否连公网"是一个集群级全局配置，部署时设定一次，无需逐环境判断。

但隔离环境下，不同中间件镜像分散在不同私有仓（如 MySQL 在 Harbor、Redis 在 Nexus），所以仍需一个**镜像源映射表 + 镜像解析器**，由系统查表决定每个镜像从哪个仓拉。

> **为什么不能用 registry mirror 简化**：containerd 的 registry mirror 是按来源域名统一转发的（如所有 `docker.io` 都转到某一个仓），无法处理"同一个 `docker.io` 来源要分流到 Harbor 和 Nexus 两个不同仓"的多仓场景。因此多仓环境下必须保留映射表 + Webhook 重写方案。仅当所有私有镜像集中在单一仓时，才可改用 registry mirror 省掉 Webhook。

**镜像解析流程**：

```
集群部署时设定全局 network-access（public | private）
        │
Operator 请求镜像（mysql:8.0）
        │
        ▼
镜像解析器（查映射表 + 读集群全局配置）
        │
   集群是 public?
        │
   ┌────┴────┐
   ▼         ▼
  是         否
（公网）    （隔离）
   │         │
   ▼         ▼
公网镜像源  私有镜像仓（按映射表分流）
docker.io  harbor / nexus
quay.io   （重写镜像名 + 注入凭证）
   │         │
   └────┬────┘
        ▼
   Pod 拉取镜像启动
```

**集群级全局配置**（部署时设定一次）：

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: sre-gym-system-config
  namespace: sre-gym-system
data:
  network-access: "private"     # public | private —— 整个集群统一
```

**镜像源映射表**（集中维护，逐镜像登记各仓地址）：

```yaml
apiVersion: v1
kind: ConfigMap
metadata:
  name: image-registry-map
  namespace: sre-gym-system
data:
  registry-map.yaml: |
    sources:
      public:                                    # 集群为 public 时用
        default: docker.io
        quay: quay.io
      private:                                   # 集群为 private 时用，分散多仓
        harbor: harbor.internal.corp:5000
        nexus: nexus.internal.corp:8082

    # 逐镜像映射：logical name → 公网地址 + 私有仓地址
    images:
      mysql:
        version: "8.0"
        public:  "docker.io/library/mysql:8.0"
        private: "harbor.internal.corp:5000/middleware/mysql:8.0"     # 在 harbor
      kafka:
        version: "3.6"
        public:  "quay.io/strimzi/kafka:0.39.0-kafka-3.6.0"
        private: "harbor.internal.corp:5000/strimzi/kafka:0.39.0-kafka-3.6.0"  # 在 harbor
      redis:
        version: "7.2"
        public:  "docker.io/bitnami/redis:7.2"
        private: "nexus.internal.corp:8082/middleware/redis:7.2"      # 在 nexus，不在 harbor
```

> 私有镜像分散在 Harbor 与 Nexus 多个仓，这正是必须逐镜像查表、而不能用统一前缀简单替换的原因。

**镜像解析器**（读集群全局配置，不再逐环境查询）：

```python
class ImageResolver:
    """查映射表，按集群全局网络属性解析镜像实际拉取地址"""

    def __init__(self, registry_map: dict, system_config: dict):
        self.map = registry_map
        # 集群级全局属性，初始化时读一次即可，无需传 env
        self.network_access = system_config["network-access"]

    def resolve(self, image_logical: str) -> str:
        name, version = image_logical.split(":")        # 形如 "mysql:8.0"
        entry = self.map["images"].get(name)
        if not entry:
            raise ImageNotInMap(f"{name} 不在镜像映射表中，请先登记")

        if self.network_access == "public":
            return entry["public"]              # 直接从公网拉
        else:
            addr = entry["private"]
            if not addr:
                # 私有仓里没有 → 触发同步任务
                raise ImageNotSynced(f"{name}:{version} 未同步到私有仓，触发同步")
            return addr                          # 从对应私有仓拉（harbor 或 nexus，由映射表决定）
```

**用 MutatingWebhook 自动重写镜像地址**：不修改各 Operator 的配置（它们硬编码官方镜像名），而是在 Pod 准入阶段拦截并重写。集群为 private 时统一注入私有仓凭证。

```python
class ImageRewriteWebhook:
    """拦截 Pod 创建，重写所有容器镜像为解析后的地址"""

    def __init__(self, resolver: ImageResolver, system_config: dict):
        self.resolver = resolver
        self.network_access = system_config["network-access"]   # 集群级，读一次

    def mutate(self, pod_spec: dict) -> list[JSONPatch]:
        patches = []

        for i, container in enumerate(pod_spec["containers"]):
            original = container["image"]                  # docker.io/library/mysql:8.0
            logical  = self.to_logical_name(original)      # → mysql:8.0
            resolved = self.resolver.resolve(logical)      # → harbor 或 nexus 的地址

            if resolved != original:
                patches.append({
                    "op": "replace",
                    "path": f"/spec/containers/{i}/image",
                    "value": resolved
                })

        # 集群为 private 时，所有 Pod 统一注入私有仓拉取凭证
        # 注意：多仓需为每个仓各配一个 imagePullSecret
        if self.network_access == "private":
            patches.append({
                "op": "add",
                "path": "/spec/imagePullSecrets",
                "value": [
                    {"name": "harbor-pull-secret"},
                    {"name": "nexus-pull-secret"}
                ]
            })

        return patches
```

> **多仓凭证提示**：Harbor 和 Nexus 各需一个 `imagePullSecret`。统一全部注入即可——Kubelet 会根据镜像地址自动匹配对应仓的凭证，多余的凭证不影响拉取。

这样所有 Operator 都无感知——照常用官方镜像名声明 Pod，Webhook 在准入阶段自动重写。新增中间件类型只需在映射表加一行，不必改任何 Operator。

**私有仓缺镜像时的自动同步**：隔离集群常见问题是私有仓缺少所需版本，Agent 可触发同步任务（用 skopeo 在有公网出口的同步节点执行，复制到映射表指定的目标仓）。

```python
class ImageSyncJob:
    def sync_to_private(self, image_logical: str):
        name, version = image_logical.split(":")
        public_addr  = self.map["images"][name]["public"]
        private_addr = self.map["images"][name]["private"]   # 目标仓由映射表决定

        # skopeo 跨仓复制（在有公网出口的同步节点执行）
        run(f"skopeo copy docker://{public_addr} docker://{private_addr}")

        # 同步完成后更新映射表状态
        self.mark_synced(image_logical)
```

**小结**：集群级统一网络属性让"判断从哪拉"简化为读一个全局配置，但多仓分布让映射表 + Webhook 重写方案不可省略。两者结合：全局配置决定 public/private，映射表决定 private 时具体落到哪个仓。

---

## 7. 中间件沙箱自动配置

### 7.1 MySQL 沙箱

**挑战**：Schema 同步、数据脱敏、连接串自动替换。

```python
class MySQLSandboxProvisioner:
    def provision(self, spec: MiddlewareSpec) -> SandboxInstance:

        # 1. Helm 拉起轻量 MySQL（版本与生产一致，规格缩容 1/4）
        helm_values = {
            "image": {"tag": spec.prod_version},
            "resources": {
                "requests": {"cpu": "500m", "memory": "512Mi"},
                "limits":   {"cpu": "2",   "memory": "2Gi"}
            },
            "auth": {
                "rootPassword": generate_random_password(),
                "database":     spec.database_name
            }
        }
        self.helm.install(f"mysql-{self.drill_id}", "bitnami/mysql",
                          helm_values, namespace=self.drill_ns, wait=True, timeout="3m")

        # 2. Schema 同步（仅结构，不含数据）
        schema_sql = self.export_schema(spec.prod_host, spec.database_name)
        self.apply_schema(f"mysql-{self.drill_id}.{self.drill_ns}.svc", schema_sql)

        # 3. 注入脱敏种子数据
        #    - 手机号：随机生成合法格式
        #    - 身份证：随机生成合法校验位
        #    - 姓名：Faker 中文姓名
        #    - 金额：随机合理区间
        seed_data = self.generate_seed_data(spec.database_name, row_count=10000)
        self.load_seed_data(seed_data)

        return SandboxInstance(
            host=f"mysql-{self.drill_id}.{self.drill_ns}.svc.cluster.local",
            port=3306,
            database=spec.database_name,
            username="drilluser",
            password=helm_values["auth"]["rootPassword"]
        )
```

### 7.2 Redis 沙箱

**重点**：热 Key 预热，防止演练初期大量 Cache Miss 干扰结果。

```python
class RedisSandboxProvisioner:
    def provision(self, spec: MiddlewareSpec) -> SandboxInstance:

        # 1. 部署 Redis（架构与生产一致：Standalone / Sentinel / Cluster）
        self.helm.install(f"redis-{self.drill_id}", "bitnami/redis", {
            "architecture": spec.prod_mode,
            "auth": {"password": generate_random_password()}
        }, namespace=self.drill_ns, wait=True)

        # 2. 热 Key 预热（关键步骤）
        #    从生产扫描 Top 500 热 Key 的数据结构（不含真实值）
        hot_keys = self.scan_hot_keys(spec.prod_host, top_n=500)
        warmup_cmds = self.build_warmup_commands(hot_keys)
        self.execute_pipeline(sandbox_host, warmup_cmds)

        # 3. 注入演练专用 Session / Token（如有）
        if spec.has_session_cache:
            self.inject_test_tokens(sandbox_host, count=1000)

        return SandboxInstance(
            host=f"redis-{self.drill_id}.{self.drill_ns}.svc.cluster.local",
            port=6379
        )
```

### 7.3 Kafka 沙箱

**重点**：Topic 结构镜像、ConsumerGroup 隔离，防止 Offset 污染。

```python
class KafkaSandboxProvisioner:
    def provision(self, spec: MiddlewareSpec) -> SandboxInstance:

        # 1. Strimzi Operator 拉起单节点 Kafka
        self.k8s.apply({
            "apiVersion": "kafka.strimzi.io/v1beta2",
            "kind": "Kafka",
            "metadata": {"name": f"kafka-{self.drill_id}", "namespace": self.drill_ns},
            "spec": {
                "kafka":     {"replicas": 1, "storage": {"type": "ephemeral"}},
                "zookeeper": {"replicas": 1, "storage": {"type": "ephemeral"}}
            }
        })
        self.wait_ready(f"kafka-{self.drill_id}")

        # 2. 镜像生产 Topic 结构（降低分区数以节省资源）
        for topic in self.list_topics(spec.prod_bootstrap):
            if topic.name in spec.target_topics:
                self.create_topic(sandbox_bootstrap, {
                    "name":               topic.name,
                    "partitions":         min(topic.partitions, 3),
                    "replication_factor": 1,
                    "config":             topic.config   # 保留 retention.ms 等配置
                })

        # 3. 创建演练专用 ConsumerGroup（加 drill 前缀）
        for group in spec.consumer_groups:
            drill_group = f"drill-{self.drill_id}-{group}"
            self.reset_offset(sandbox_bootstrap, drill_group, "latest")

        return SandboxInstance(
            bootstrap=f"kafka-{self.drill_id}-kafka-bootstrap.{self.drill_ns}.svc:9092",
            consumer_group_prefix=f"drill-{self.drill_id}-"
        )
```

### 7.4 其他中间件

| 中间件 | Helm Chart | 自动化要点 |
|--------|-----------|-----------|
| Elasticsearch | elastic/elasticsearch | ECK Operator 单节点，同步 Index Mapping，注入少量测试文档 |
| MongoDB | bitnami/mongodb | 同步集合结构和索引定义，Faker 生成种子文档 |
| RocketMQ | apache/rocketmq | 同步 Topic / ConsumerGroup 定义，演练专用 namespace 隔离 |
| RabbitMQ | bitnami/rabbitmq | 克隆 Exchange / Queue / Binding 定义，独立 vhost |
| Nacos | nacos/nacos-server | 克隆目标服务配置项，所有中间件地址替换为沙箱地址后重新发布 |
| 外部 HTTP | - | WireMock 自动生成 Mock 桩，基于流量录制提取响应模板 |

### 7.5 配置注入：LLM 语义识别连接串

应用的中间件配置散落在 ConfigMap / Secret / Nacos / 环境变量中，且不同框架的 key 名称各异（`spring.datasource.url` / `db.host` / `DATABASE_URL` 等）。Agent 通过 LLM **语义理解**统一处理，无需为每种框架编写解析规则。

```python
class ConfigInjector:
    def inject(self, app_spec: AppSpec, sandbox_map: dict[str, SandboxInstance]):

        # 1. 拉取原始 ConfigMap，深拷贝到演练 Namespace
        original_cm = self.k8s.get_configmap(app_spec.name, app_spec.prod_ns)
        drill_cm = deepcopy(original_cm)
        drill_cm.metadata.namespace = self.drill_ns

        # 2. LLM 语义识别中间件连接串
        prompt = f"""
        以下是应用的配置内容，请识别所有中间件连接配置，返回 JSON 数组。
        每项包含：key（配置项名称）、type（mysql/redis/kafka/es 等）、original_value（原始值）
        配置内容：
        {json.dumps(drill_cm.data, ensure_ascii=False, indent=2)}
        """
        refs = self.llm.parse_json(prompt)

        # 3. 替换为沙箱地址
        for ref in refs:
            sandbox = sandbox_map[ref["type"]]
            drill_cm.data[ref["key"]] = self.rewrite_connection_string(
                ref["original_value"],
                sandbox.host, sandbox.port,
                sandbox.username, sandbox.password
            )

        # 4. 同步 Nacos 配置（如有）
        if app_spec.uses_nacos:
            self.sync_nacos_config(drill_cm.data, sandbox_map["nacos"])

        # 5. 应用 ConfigMap 并部署应用
        self.k8s.apply(drill_cm)
        self.deploy_app(app_spec, config_map_name=drill_cm.metadata.name)
```

### 7.6 外部依赖 Mock 自动化

```python
class ExternalMockProvisioner:
    def provision(self, traffic_recordings: list[TrafficRecord]):

        # 提取外部 HTTP 调用（集群外域名）
        external_calls = [r for r in traffic_recordings if r.is_external]

        # 为每个外部服务生成 WireMock Stub
        stubs = []
        for call in external_calls:
            stubs.append({
                "request": {
                    "method": call.method,
                    "url":    call.path,
                    "bodyPatterns": [{"matchesJsonPath": p} for p in call.key_fields]
                },
                "response": {
                    "status": call.typical_status,
                    "body":   self.anonymize(call.typical_body),
                    "headers": {"Content-Type": "application/json"},
                    "fixedDelayMilliseconds": int(call.p50_latency_ms)
                }
            })

        # 部署 WireMock 并加载 Stubs
        self.helm.install("wiremock", "wiremock/wiremock", namespace=self.drill_ns)
        self.wiremock_admin.post_stubs(stubs)

        # CoreDNS 劫持外部域名 → WireMock
        self.inject_coredns_override(external_domains, wiremock_service_ip)
```

---

## 8. 运行态智能分析与建议

### 8.1 可用性设计问题发现

通过关联 Trace / Metrics / Logs 三类信号，Agent 能从运行态现象推断代码层面的设计缺陷：

| 运行态现象 | 推断的设计问题 | 建议 |
|-----------|--------------|------|
| 错误时 QPS 不降反升（重试风暴） | 重试无退避策略，无 Jitter | 指数退避 + 随机抖动，熔断状态下禁重试 |
| 一个依赖慢 → 全链路 RT 飙升 | 无独立线程池 / 信号量隔离 | Bulkhead 模式 + 熔断保护 |
| 缓存失效时 DB 压力周期性暴涨 | 热点缓存无互斥锁，无空值缓存 | 分布式锁 + 随机 TTL |
| 故障重试后数据重复写入 | 接口未做幂等 Token 校验 | 基于唯一键的幂等设计 |
| 压测时 P99 周期性抖动（GC 相关） | 堆内存配置不合理或内存泄漏 | 内存分配分析 + JVM 调优建议 |
| 慢 SQL 期间服务挂死 | 连接池上限过低，无获取超时 | 连接池大小 + 获取超时配置 |
| 熔断后流量仍打到故障服务 | 熔断器未接入或配置错误 | 校验 Sentinel / Resilience4j 配置 |
| 超时未能触发降级 | 超时时间 > 熔断等待时间 | 对齐超时与熔断参数 |

### 8.2 分析 Agent 实现

```python
class AnalysisAgent:

    def analyze(self, drill_id: str, drill_ns: str) -> AnalysisReport:

        # 1. 拉取压测区间的全量遥测数据
        time_range = self.get_drill_time_range(drill_id)
        data = {
            "metrics":     self.prometheus.query_range(ANALYSIS_QUERIES, time_range),
            "slow_traces": self.jaeger.query_slow_traces(drill_ns, threshold_ms=500),
            "error_logs":  self.loki.query_logs(drill_ns, level="ERROR"),
            "jmeter_agg":  self.jmeter.get_aggregate_report(drill_id),
            "chaos_events": self.chaos_gateway.get_events(drill_id)
        }

        # 2. LLM 多维度分析
        analysis_prompt = f"""
        你是资深 SRE 专家，请分析以下演练数据，识别可用性设计问题。

        演练目标：{self.get_drill_goal(drill_id)}
        稳态假设：{self.get_hypothesis(drill_id)}

        压测摘要：
        - 最大 TPS：{data['jmeter_agg']['max_tps']}
        - P99 延迟：{data['jmeter_agg']['p99_ms']}ms
        - 错误率：{data['jmeter_agg']['error_rate']}%

        故障注入事件：
        {json.dumps(data['chaos_events'], ensure_ascii=False, indent=2)}

        关键指标趋势：
        {self.format_metrics_summary(data['metrics'])}

        慢调用链 Top 10：
        {self.format_slow_traces(data['slow_traces'])}

        异常日志摘要：
        {self.summarize_error_logs(data['error_logs'])}

        请输出 JSON 格式报告，包含：
        1. overall_health_score（0-100）
        2. hypothesis_validated（true/false）
        3. issues：发现的问题列表，每项包含：
           - severity（critical/high/medium/low）
           - category（重试/熔断/超时/幂等/连接池/缓存/其他）
           - description（问题描述）
           - evidence（运行态证据）
           - recommendation（具体建议，包括代码/配置示例）
        4. capacity_assessment：容量水位分析
        5. next_drill_suggestions：下次演练推荐场景
        """

        return self.llm.parse_json(analysis_prompt)
```

### 8.3 容量水位分析

```python
CAPACITY_QUERIES = {
    "cpu_saturation":    'avg(rate(container_cpu_usage_seconds_total[5m])) by (pod) / avg(kube_pod_container_resource_limits{resource="cpu"}) by (pod)',
    "memory_saturation": 'avg(container_memory_working_set_bytes) by (pod) / avg(kube_pod_container_resource_limits{resource="memory"}) by (pod)',
    "db_connections":    'mysql_global_status_threads_connected / mysql_global_variables_max_connections',
    "redis_memory":      'redis_memory_used_bytes / redis_memory_max_bytes',
    "kafka_lag":         'sum(kafka_consumergroup_lag) by (consumergroup, topic)',
    "jvm_heap":          'jvm_memory_used_bytes{area="heap"} / jvm_memory_max_bytes{area="heap"}'
}
```

### 8.4 演练报告结构

```json
{
  "drill_id": "drill-order-service-20240315-a3f2",
  "overall_health_score": 72,
  "hypothesis_validated": true,
  "summary": "订单服务熔断机制基本有效，但发现重试策略缺陷导致流量放大，建议高优修复。",

  "issues": [
    {
      "severity": "high",
      "category": "重试策略",
      "description": "熔断触发后重试未停止，被依赖服务流量放大 2.3 倍",
      "evidence": "payment-service QPS 在订单服务熔断后从 800 升至 1840，持续 45 秒",
      "recommendation": "在 Sentinel 配置中，熔断 OPEN 状态下将重试次数设为 0；或在 Feign 配置中对 CircuitBreakerOpenException 不触发重试。\n\n示例（Resilience4j）：\n  retry.instances.payment.ignore-exceptions=CircuitBreakerOpenException"
    },
    {
      "severity": "medium",
      "category": "超时配置",
      "description": "订单服务 Feign 超时时间（5000ms）远大于熔断慢调用阈值（2000ms），导致熔断需等待大量慢请求积累",
      "evidence": "故障注入 3000ms 延迟后，熔断触发延迟 23 秒（正常应 < 5 秒）",
      "recommendation": "对齐超时与熔断参数：Feign timeout ≤ 慢调用阈值 × 1.2"
    }
  ],

  "capacity_assessment": {
    "bottleneck": "payment-service CPU 在 2000 TPS 时饱和度达 85%",
    "safe_capacity": "当前架构安全水位约 1600 TPS",
    "scale_recommendation": "增加 payment-service 副本数至 6（当前 4），预计可支撑 2400 TPS"
  },

  "next_drill_suggestions": [
    "验证修复后重试策略的有效性（复现本次场景）",
    "测试数据库连接池耗尽场景（当前未覆盖）",
    "验证大促流量（5x 正常负载）下的扩缩容速度"
  ]
}
```

---

## 9. 安全护栏与管控

### 9.1 护栏层次

| 层次 | 机制 | 说明 |
|------|------|------|
| 环境隔离 | Namespace + NetworkPolicy | 演练流量不出沙箱 |
| 时间窗口 | 演练计划校验 | 仅在预定义时间窗口内执行 |
| 影响范围 | Pod 数量 / 百分比上限 | 防止全量 Pod 被杀 |
| 持续时间 | 强制最大超时 | 故障不超过 N 秒自动恢复 |
| 并发限制 | 活跃实验数上限 | 禁止故障叠加失控 |
| 人工审批 | Human-in-the-loop | 高风险操作需确认 |
| 操作审计 | 全量审计日志 | 可追溯每次操作 |
| 紧急中止 | 一键停止按钮 | Web 控制台 / CLI 均可触发 |

### 9.2 生产环境额外保护

若演练目标为生产环境（部分 SRE 团队会在生产低峰期演练），需要额外：

- 双人审批（申请人 + 审批人不同账号）
- 强制降低故障影响范围（最多影响 10% 实例）
- 演练期间自动拉高告警灵敏度
- 保持人工 On-call 待命

---

## 10. 技术选型汇总

### 10.1 核心组件

| 模块 | 推荐方案 | 备选 |
|------|---------|------|
| Agent 框架 | LangGraph | AutoGen, 自研状态机 |
| 大语言模型 | Claude 3.5 / GPT-4o | Qwen2.5（私有化部署） |
| 压测引擎 | JMeter 5.6（分布式） | Gatling, k6 |
| Chaos 工具（K8s） | Chaos Mesh | Litmus Chaos |
| Chaos 工具（网络） | Toxiproxy | tc + iptables |
| 可观测性 | Prometheus + Jaeger + Loki | - |
| MySQL Operator | Oracle MySQL Operator / Percona PXC | **非** CloudNativePG（那是 PG 的） |
| PostgreSQL Operator | CloudNativePG | - |
| Kafka Operator | Strimzi | - |
| Redis Operator | spotahome/OT-Container-Kit / Dragonfly | - |
| MongoDB Operator | MongoDB Community Operator | - |
| 环境租约管理 | 自研 DrillEnvironment CRD + Controller | Crossplane（重） |
| 镜像同步 | skopeo | Harbor 主从复制 |
| 镜像重写 | MutatingAdmissionWebhook | kyverno / Kustomize 后处理 |
| Mock 服务 | WireMock | MockServer |
| 流水线编排 | Argo Workflows | Tekton |
| 无状态应用部署 | Helm | - |
| 集群外托管资源 | Terraform / Pulumi（可选） | 仅 RDS/MSK 等场景需要 |

### 10.2 部署依赖

```
必须：
  - Kubernetes 1.24+
  - Helm 3
  - 中间件 Operator（按需：MySQL/Strimzi/Redis 等）
  - DrillEnvironment CRD + 租约 Controller
  - 镜像源映射表 ConfigMap + 镜像重写 Webhook
  - Prometheus + Grafana
  - Jaeger 或 Tempo（Trace 后端）
  - Loki（日志后端）
  - OpenTelemetry Collector（统一采集入口）

可选（按需接入）：
  - Istio（全链路 Trace + 流量镜像）
  - Argo Workflows（演练流水线可视化）
  - Nacos / Consul（服务注册与配置中心）
  - skopeo 同步节点（隔离环境镜像同步）
  - Terraform / Pulumi（仅集群外托管资源场景）
```

---

## 11. 分阶段落地路径

### 第一阶段（MVP，约 6 周）：JMeter Agent 化

**目标**：打通压测自动化核心流程，验证 LLM 生成脚本准确率。

**交付物**：

- 压测配置 Agent（OpenAPI Spec → JMX 生成）
- JMeter 分布式引擎自动启动
- 基础压测分析报告（TPS / P99 / 错误率 + 文本总结）
- Web 控制台基本框架

**成功标准**：

- JMeter 脚本生成准确率 ≥ 85%（可直接运行无需人工修改）
- 从提交演练目标到压测启动 ≤ 10 分钟

---

### 第二阶段（约 8 周）：演练环境自动化

**目标**：Agent 能全自动搭建包含主流中间件的隔离演练环境。

**交付物**：

- 环境克隆流水线（拓扑发现 → Operator 拉起中间件 → 配置注入）
- 中间件 Operator 接入（MySQL / Strimzi Kafka / Redis）
- 配置注入 LLM 语义解析
- NetworkPolicy 自动生成与隔离验证
- `DrillEnvironment` CRD + 租约 Controller（三种生命周期策略）
- ResourceQuota + PriorityClass 资源管控 + 总量看板
- 镜像源映射表 + 镜像重写 Webhook（公网 / 隔离双环境支持）
- 私有仓镜像自动同步（skopeo）

**成功标准**：

- 支持 MySQL + Redis + Kafka 组合的服务演练环境自动就绪
- 环境搭建耗时 ≤ 8 分钟
- 三种租约策略（auto-release / retain-on-idle / pinned）均可用
- 公网与隔离两类环境均能正确解析并拉取镜像
- `retain-on-idle` 环境复用启动 ≤ 60 秒

---

### 第三阶段（约 6 周）：可观测性分析

**目标**：分析 Agent 能从运行态数据发现可用性设计问题，输出结构化建议。

**交付物**：

- 分析 Agent 接入 Prometheus + Jaeger + Loki
- 可用性问题识别规则库（10+ 常见模式）
- 结构化演练报告（含代码级建议）
- 演练知识库（历史演练存档 + 检索）

**成功标准**：

- 压测报告包含至少 3 类可用性分析维度（重试 / 熔断 / 容量）
- 发现问题准确率 ≥ 75%（SRE 专家评审）

---

### 第四阶段（约 8 周）：故障注入 Agent + 联动

**目标**：引入 Chaos 工程，实现"压测 + 故障注入"联动演练，覆盖完整 SRE 演练场景。

**交付物**：

- 故障注入 Agent（Chaos Mesh + Toxiproxy 接入）
- Chaos 执行网关（统一接口 + 安全护栏）
- 演练编排工作流（Argo Workflows）
- 演练场景库（20+ 预置场景）
- 人工审批节点（Web 控制台集成）

**成功标准**：

- 支持 10+ 故障类型自动注入
- 故障注入 → 自动恢复端到端耗时 ≤ 5 分钟
- 重要演练场景库累计 ≥ 20 个

---

## 附录

### A. 演练场景分类参考

| 类别 | 典型场景 | 验证目标 |
|------|---------|---------|
| 依赖超时 | 核心依赖响应超时 | 熔断触发 + 降级生效 |
| 依赖不可用 | 核心依赖完全不可达 | 快速失败 + 兜底响应 |
| 资源饱和 | CPU / 内存压满 | 自动扩缩容 + 资源隔离 |
| 慢 SQL | 数据库慢查询注入 | 连接池行为 + 读超时 |
| 缓存失效 | Redis 连接断开 | 穿透保护 + 降级策略 |
| 消息积压 | Kafka 消费延迟加剧 | 背压控制 + 告警触发 |
| 网络分区 | 跨机房网络抖动 | 多活路由 + 容灾切换 |
| 容量压测 | 梯度加压至系统极限 | 容量水位 + 瓶颈定位 |

### B. 关键指标定义

| 指标 | 定义 | 告警阈值（参考） |
|------|------|----------------|
| 错误率 | 5xx 响应数 / 总请求数 | > 1% 告警，> 5% 熔断压测 |
| P99 延迟 | 99th 百分位响应时间 | > SLA 的 2 倍触发关注 |
| TPS 下降率 | 压测期间 TPS 相对基线下降比例 | > 20% 触发分析 |
| CPU 饱和度 | 实际使用 / Limit | > 80% 触发容量警告 |
| 连接池利用率 | 活跃连接 / 最大连接 | > 85% 触发警告 |

---

*文档版本：v1.0 · 最后更新：2025 年*  
*维护团队：SRE 平台工程组*
