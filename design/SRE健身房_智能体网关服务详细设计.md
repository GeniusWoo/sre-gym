# SRE 健身房 · 智能体网关服务（agent-gateway）详细设计

**版本** v1.0（开发实现版）
**配套文档** 《整体方案设计》《微服务架构方案》《演练编排服务详细设计》《故障注入服务详细设计》《压测执行服务详细设计》《Java 运行时分析服务详细设计》
**状态** 待开发

---

## 目录

1. [设计目标与范围](#1-设计目标与范围)
2. [核心定位：Agent 能力的统一入口](#2-核心定位agent-能力的统一入口)
3. [服务内部架构](#3-服务内部架构)
4. [Agent 注册与编目](#4-agent-注册与编目)
5. [工具注册表](#5-工具注册表)
6. [Agent 运行时（Function Calling 循环）](#6-agent-运行时function-calling-循环)
7. [工具调用分发与统一校验](#7-工具调用分发与统一校验)
8. [Prompt 管理](#8-prompt-管理)
9. [模型路由与抽象](#9-模型路由与抽象)
10. [限流、缓存与成本控制](#10-限流缓存与成本控制)
11. [知识库检索（RAG）](#11-知识库检索rag)
12. [gRPC 接口与事件](#12-grpc-接口与事件)
13. [数据模型](#13-数据模型)
14. [可观测性与审计](#14-可观测性与审计)
15. [部署](#15-部署)
16. [开发任务拆解](#16-开发任务拆解)
17. [测试策略](#17-测试策略)

---

## 1. 设计目标与范围

`agent-gateway` 是 SRE 健身房编排层的 Agent 能力中枢，统一封装所有 LLM Agent 的调用，对上层（drill-orchestrator）和各执行/分析服务屏蔽底层模型差异与 Function Calling 复杂度。所有"让 Agent 做决策/生成"的请求都经过它。

### 1.1 核心目标

- 提供统一接口让各服务运行 Agent（场景生成、压测配置、故障决策、代码诊断等）
- 管理工具注册表：各执行服务把自己的 Function Calling 工具注册进来，由网关统一编目
- 实现 Function Calling 多轮循环：Agent 推理 → 调工具 → 拿结果 → 再推理，直到产出
- 统一收敛 LLM 调用：Prompt 管理、模型路由、限流、缓存、成本控制
- 集成知识库检索（RAG），让 Agent 参考历史演练经验

### 1.2 范围边界

**本服务负责**：Agent 编排执行、工具注册与分发、Prompt/模型管理、LLM 调用收敛、知识库检索。

**本服务不负责**：工具的实际执行（由 chaos-runner / load-runner / java-analyzer / provisioner 等实现并注册）、演练流程编排（orchestrator）、LLM 模型自身的部署运维。

### 1.3 关键设计决策

- 工具的"声明"在网关编目，工具的"执行"在各服务——网关只做分发，不实现业务逻辑，避免成为巨石
- Agent 运行时无状态，单次会话状态随请求传递或存外部，便于水平扩展
- 模型可插拔：通过统一抽象层支持私有化模型和外部 API，便于隔离环境用私有模型

---

## 2. 核心定位：Agent 能力的统一入口

健身房里有多个 Agent 角色，分散在不同业务环节。agent-gateway 把它们的执行统一起来，避免每个服务各自对接 LLM。

```
没有网关（混乱）：
  orchestrator ──直连──▶ LLM
  load-runner  ──直连──▶ LLM     每个服务各自管 Prompt、
  chaos-runner ──直连──▶ LLM     重试、限流、模型切换……
  java-analyzer──直连──▶ LLM

有网关（收敛）：
  orchestrator ─┐
  load-runner  ─┤
  chaos-runner ─┼──▶ agent-gateway ──▶ LLM
  java-analyzer─┘    （统一 Prompt/路由/限流/工具分发）
```

### 2.1 Agent 角色一览

| Agent 角色 | 调用方 | 职责 | 主要工具来源 |
|-----------|--------|------|-------------|
| 规划 Agent | orchestrator | 生成演练场景 | 只读拓扑/知识库，无破坏性工具 |
| 压测配置 Agent | load-runner | 生成 JMX、推导压测参数 | load-runner 的 JMX 构造工具 |
| 故障决策 Agent | chaos-runner / orchestrator | 选择故障原子与参数、梯度决策 | chaos-runner 的故障原子工具 |
| 诊断 Agent | analyzer / java-analyzer | 分析数据、生成代码级建议 | 只读分析数据 |

> 同一个网关承载所有角色，靠"Agent 配置 + 工具子集"区分。每个角色只能用被授权的工具子集（如规划 Agent 拿不到注入故障的工具）。

---

## 3. 服务内部架构

```
drill-orchestrator / 执行分析服务（gRPC）
        │
┌───────▼────────────────────────────────────┐
│ agent-gateway                                │
│                                              │
│  ① 统一 API（RunAgent / InvokeTool / 流式）  │
│        │                                     │
│  ② Agent 运行时    ③ 工具注册表    ④ Prompt  │
│     多轮 FC 循环     各服务动态注册   管理     │
│        │                │           模型路由 │
│  ⑤ 工具调用分发 + 统一校验      ⑥ 限流/缓存  │
│        │                                     │
└────────┼─────────────────────────┬───────────┘
         │ 分发工具调用             │ LLM 请求
┌────────▼──────────────┐  ┌───────▼────────┐
│ 下游服务（工具实现方） │  │ LLM 后端        │
│ chaos-runner          │  │ 私有化 / API    │
│ load-runner           │  └────────────────┘
│ java-analyzer         │
│ provisioner/collector │       知识库（RAG 检索）
└────────────────────────┘
```

### 3.1 模块职责

| 模块 | 职责 |
|------|------|
| 统一 API | 接收 RunAgent 请求，支持流式返回 Agent 推理过程 |
| Agent 运行时 | 驱动 Function Calling 多轮循环，管理单次会话 |
| 工具注册表 | 维护各服务注册的工具定义，按 Agent 角色授权工具子集 |
| Prompt 管理 | 各 Agent 角色的系统提示模板，版本化管理 |
| 模型路由 | 按角色/负载选择模型，统一不同模型的接口差异 |
| 工具调用分发 | 把 Agent 的工具调用路由到对应下游服务，统一校验与审计 |
| 限流/缓存 | LLM 请求限流、结果缓存、成本控制 |
| 知识库检索 | RAG，为 Agent 提供历史经验上下文 |

### 3.2 技术栈

- 语言：Python（贴近 LLM 生态，工具/SDK 成熟）
- Agent 框架：可用 LangGraph 管单 Agent 内部循环，或自研轻量 FC 循环
- 模型抽象：统一封装（兼容 OpenAI 风格 API，便于对接私有化模型如 vLLM 部署的 Qwen）
- 存储：PostgreSQL（Prompt 版本、调用记录）+ Redis（缓存、限流）

---

## 4. Agent 注册与编目

每个 Agent 角色是一份配置，定义它的系统提示、可用工具子集、模型偏好、约束。

### 4.1 Agent 配置

```yaml
AgentDefinition:
  id: planning-agent
  name: 演练规划 Agent
  description: 基于服务拓扑和历史记录生成演练场景
  system_prompt_ref: prompts/planning/v3      # Prompt 模板引用
  allowed_tools:                                # 授权工具子集（白名单）
    - query_service_topology                    # 只读
    - search_knowledge_base                     # 只读
    # 注意：不含任何 inject_* / start_load_test 等破坏性工具
  model_preference: { tier: "advanced", fallback: "standard" }
  max_iterations: 8                             # FC 循环上限
  output_schema_ref: schemas/scenario_list      # 期望输出结构
```

### 4.2 工具授权原则（最小权限）

不同 Agent 角色严格隔离工具权限，这是安全的关键一环：

| Agent | 可用工具 | 禁用工具 |
|-------|---------|---------|
| 规划 Agent | 只读拓扑、知识库检索 | 所有破坏性工具 |
| 压测配置 Agent | JMX 构造、压测控制 | 故障注入工具 |
| 故障决策 Agent | 故障原子注入/回收/查询 | 压测脚本构造 |
| 诊断 Agent | 只读分析数据、知识库 | 所有执行类工具 |

> 即使 LLM 被诱导想调用越权工具，工具注册表的授权校验也会拒绝——破坏性能力按角色严格收口。

---

## 5. 工具注册表

工具的"声明"集中在网关，"执行"分散在各服务。各服务启动时把自己的工具注册进来。

### 5.1 工具注册

```python
# 各服务启动时调用网关注册（或网关从配置加载）
ToolRegistration:
  tool_name: inject_network_fault
  owner_service: chaos-runner            # 谁实现
  endpoint: chaos-runner.sre-gym-system:9090   # 分发目标
  grpc_method: ChaosRunner.InjectFault   # 调用方法
  schema: {...}                          # Function Calling JSON Schema
  category: fault_atom                   # 工具分类
  destructive: true                      # 是否破坏性（影响授权）
```

### 5.2 工具来源汇总

工具注册表汇集前述各服务定义的工具：

| 来源服务 | 注册的工具 |
|---------|-----------|
| chaos-runner | inject_network_fault / inject_pod_fault / inject_stress_fault / recover_fault / get_experiment_status |
| load-runner | create_thread_group / add_http_sampler / ... / start_load_test / get_load_test_progress / stop_load_test / get_load_test_report |
| java-analyzer | configure_observation / get_runtime_data |
| provisioner | query_service_topology / get_middleware_config |
| collector | query_metrics / query_traces / query_logs |
| 知识库 | search_knowledge_base |

### 5.3 动态编目

工具注册表支持运行时增删——新增一个执行服务或新工具，注册即可被 Agent 使用，无需改网关代码。这是健身房能力可扩展的基础。

---

## 6. Agent 运行时（Function Calling 循环）

Agent 运行时驱动一次 Agent 会话的多轮 Function Calling 循环。

### 6.1 循环逻辑

```python
def run_agent(agent_def: AgentDefinition, input: dict, ctx: AgentContext) -> AgentResult:
    # 1. 组装初始消息：系统提示 + 知识库检索结果 + 用户输入
    system_prompt = prompt_manager.render(agent_def.system_prompt_ref, ctx)
    rag_context = knowledge_base.search(input, agent_def) if agent_def.use_rag else ""
    messages = [
        {"role": "system", "content": system_prompt + rag_context},
        {"role": "user", "content": format_input(input)}
    ]

    # 2. 取该 Agent 授权的工具子集
    tools = tool_registry.get_authorized_tools(agent_def.allowed_tools)

    # 3. Function Calling 多轮循环
    for iteration in range(agent_def.max_iterations):
        resp = model_router.chat(
            model=resolve_model(agent_def),
            messages=messages,
            tools=tools
        )

        if resp.has_tool_calls():
            for call in resp.tool_calls:
                # 分发到下游服务执行（经统一校验）
                result = tool_dispatcher.invoke(call, agent_def, ctx)
                messages.append(tool_result_message(call, result))
            continue   # 带工具结果再推理

        # 无工具调用 = Agent 给出最终输出
        return parse_output(resp, agent_def.output_schema_ref)

    raise MaxIterationsExceeded(agent_def.max_iterations)
```

### 6.2 流式返回

支持把 Agent 的推理过程（思考、工具调用、中间结果）流式返回给调用方，便于 Web 控制台实时展示"Agent 正在做什么"——尤其对人工审批场景，让审批人看到 Agent 的决策依据。

### 6.3 迭代上限保护

`max_iterations` 防止 Agent 陷入死循环（反复调工具不收敛）。达到上限则报错，由调用方降级处理（如规划失败则用场景模板兜底）。

---

## 7. 工具调用分发与统一校验

这是网关把工具调用路由到下游服务的环节，也是统一收敛安全校验的地方。

### 7.1 分发逻辑

```python
class ToolDispatcher:
    def invoke(self, call: ToolCall, agent_def: AgentDefinition, ctx: AgentContext) -> dict:
        reg = self.registry.lookup(call.tool_name)

        # 1. 授权校验：该 Agent 是否被授权用此工具
        if call.tool_name not in agent_def.allowed_tools:
            raise UnauthorizedTool(f"{agent_def.id} 无权调用 {call.tool_name}")

        # 2. 参数 Schema 校验
        validate_against_schema(call.arguments, reg.schema)

        # 3. 注入演练上下文（drill_id 等，防止 Agent 漏传或乱传）
        args = self.inject_context(call.arguments, ctx)

        # 4. 审计落库（调用前）
        audit_id = self.audit.record_call(call, agent_def, ctx)

        # 5. 分发到下游服务（gRPC）—— 实际业务校验在下游（如 chaos-runner 护栏）
        try:
            result = self.grpc_invoke(reg.endpoint, reg.grpc_method, args)
            self.audit.record_result(audit_id, result)
            return result
        except Exception as e:
            self.audit.record_error(audit_id, e)
            return normalize_error(e)   # 错误归一，返回给 Agent 可理解的形式
```

### 7.2 双层校验

网关做"授权 + 参数格式"校验；下游服务做"业务安全"校验。两层互不替代：

| 层 | 校验内容 | 例子 |
|----|---------|------|
| 网关层 | 工具授权、参数 Schema、上下文注入 | 规划 Agent 不能调注入工具；参数类型对不对 |
| 下游层 | 业务安全护栏 | chaos-runner 校验目标是 drill- Namespace、范围上限、时长兜底 |

> 网关不重复实现下游的业务护栏（如故障范围限制仍由 chaos-runner 负责），避免护栏逻辑两处维护、不一致。网关只管"谁能调什么"，下游管"这次调用安不安全"。

### 7.3 错误归一

下游各种错误（gRPC 错误、业务拒绝、超时）统一转成 Agent 能理解的结构化错误消息，让 Agent 据此调整决策（如故障被护栏降级了，Agent 知道实际影响范围变了）。

---

## 8. Prompt 管理

### 8.1 版本化 Prompt 模板

各 Agent 角色的系统提示集中管理、版本化，支持灰度和回滚。Prompt 是影响 Agent 质量的关键，独立管理避免散落代码。

```yaml
PromptTemplate:
  ref: prompts/planning/v3
  agent: planning-agent
  template: |
    你是资深 SRE 专家，负责为服务生成演练场景。
    给定服务拓扑：{topology}
    历史演练发现：{history}
    生成 3-5 个演练场景，每个包含 name/hypothesis/steps/success_criteria/risk_level。
    约束：故障原子只能用 {available_atoms}，参数在安全范围内。
    以 JSON 数组输出。
  variables: [topology, history, available_atoms]
  version: 3
  status: active            # active / canary / deprecated
```

### 8.2 变量注入

Prompt 模板的变量由网关在运行时填充（拓扑来自 provisioner、历史来自知识库、可用故障原子来自工具注册表），Agent 角色定义只声明需要哪些变量。

---

## 9. 模型路由与抽象

### 9.1 模型抽象层

统一封装不同模型后端，对上层提供一致接口。便于隔离环境用私有化模型，公网环境用 API。

```yaml
ModelBackends:
  advanced:
    provider: private_vllm                 # 私有化部署
    endpoint: http://vllm.sre-gym-system:8000/v1
    model: qwen2.5-72b
  standard:
    provider: private_vllm
    endpoint: http://vllm.sre-gym-system:8000/v1
    model: qwen2.5-32b
  # 公网环境可选外部 API（隔离环境不可用）
  external:
    provider: anthropic_api
    model: claude-3-5
```

### 9.2 路由策略

| 策略 | 说明 |
|------|------|
| 按角色 | 复杂任务（规划、诊断）用 advanced，简单任务用 standard |
| 按负载 | 高峰期降级到 standard 保吞吐 |
| 降级链 | advanced 不可用时 fallback 到 standard |
| 隔离约束 | 隔离环境禁用 external，强制私有模型 |

> 隔离集群下，LLM 必须私有化部署（如 vLLM 跑 Qwen）。模型抽象层让上层 Agent 逻辑不感知部署形态，切换模型不改 Agent 代码。

---

## 10. 限流、缓存与成本控制

### 10.1 限流

- 按调用方服务限流，防止某个服务（如大量定时演练并发）打爆 LLM 后端
- 队列 + 背压：超过容量的请求排队，而非直接失败
- 与 load-runner 的 HPA 配合：LLM 请求队列长度作为扩缩容信号

### 10.2 缓存

- 相同输入的 Agent 请求结果缓存（如同一服务短时间内重复生成场景）
- 工具调用结果在单次会话内缓存（避免重复查同一拓扑）

### 10.3 成本控制

- 记录每次 Agent 会话的 token 消耗
- 按演练/服务/团队统计成本
- 私有化模型按 GPU 占用时长核算，纳入演练成本（与环境成本合并）

---

## 11. 知识库检索（RAG）

让 Agent 参考历史经验，是健身房"越用越聪明"的关键。

### 11.1 检索流程

```
规划 Agent 生成场景前：
  → 检索知识库：该服务/同类服务的历史演练记录、已发现问题、有效场景
  → 把检索结果注入 Prompt 上下文
  → Agent 据此优先覆盖历史出问题的链路、复用有效场景
```

### 11.2 知识库内容

| 内容 | 来源 | 用途 |
|------|------|------|
| 历史演练报告 | analyzer / java-analyzer 归档 | 了解服务历史问题 |
| 有效场景 | orchestrator 固化的优质场景 | 复用编排经验 |
| 代码缺陷案例 | java-analyzer 诊断结果 | 识别类似代码模式 |

向量化存储（pgvector），按语义检索。诊断 Agent 也用它检索"类似的代码缺陷以前怎么修的"。

---

## 12. gRPC 接口与事件

```protobuf
service AgentGateway {
  // 运行一个 Agent，返回最终结构化输出
  rpc RunAgent(RunAgentRequest) returns (RunAgentResponse);
  // 流式运行，返回推理过程
  rpc RunAgentStream(RunAgentRequest) returns (stream AgentEvent);
  // 工具注册（各服务启动时调用）
  rpc RegisterTool(ToolRegistration) returns (RegisterResponse);
  // 列出某 Agent 可用工具
  rpc ListAgentTools(AgentToolsRequest) returns (ToolList);
}

message RunAgentRequest {
  string agent_id   = 1;          // 如 planning-agent
  map<string, string> input = 2;  // Agent 输入
  AgentContext context = 3;       // drill_id、target_namespace 等
}

message AgentContext {
  string drill_id          = 1;
  string target_namespace  = 2;
  string requested_by      = 3;
}

message RunAgentResponse {
  string output_json = 1;         // 结构化输出
  int32  iterations  = 2;         // 实际循环轮数
  int32  tokens_used = 3;
}

message AgentEvent {              // 流式事件
  string type    = 1;             // thinking / tool_call / tool_result / output
  string content = 2;
}
```

---

## 13. 数据模型

```sql
CREATE TABLE agent_sessions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_id      VARCHAR(64) NOT NULL,
    drill_id      VARCHAR(64),
    input         JSONB,
    output        JSONB,
    iterations    INTEGER,
    tokens_used   INTEGER,
    model_used    VARCHAR(64),
    status        VARCHAR(16),    -- success / max_iter / error
    requested_by  VARCHAR(128),
    created_at    TIMESTAMPTZ DEFAULT now(),
    duration_ms   INTEGER
);

CREATE TABLE tool_invocations (   -- 工具调用审计
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id  UUID REFERENCES agent_sessions(id),
    tool_name   VARCHAR(64) NOT NULL,
    owner_service VARCHAR(64),
    arguments   JSONB,
    result      JSONB,
    error       TEXT,
    ts          TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE prompt_templates (
    ref         VARCHAR(128) PRIMARY KEY,
    agent_id    VARCHAR(64) NOT NULL,
    template    TEXT NOT NULL,
    version     INTEGER,
    status      VARCHAR(16),       -- active / canary / deprecated
    updated_at  TIMESTAMPTZ DEFAULT now()
);

CREATE TABLE registered_tools (
    tool_name     VARCHAR(64) PRIMARY KEY,
    owner_service VARCHAR(64) NOT NULL,
    endpoint      VARCHAR(128),
    grpc_method   VARCHAR(128),
    schema        JSONB,
    category      VARCHAR(32),
    destructive   BOOLEAN
);
```

---

## 14. 可观测性与审计

| 指标 | 说明 |
|------|------|
| `agent_run_total{agent_id,status}` | Agent 运行次数 |
| `agent_iterations` | FC 循环轮数分布 |
| `agent_tokens_used{agent_id,model}` | token 消耗 |
| `tool_invoke_total{tool_name,result}` | 工具调用次数 |
| `tool_invoke_unauthorized_total{agent_id}` | 越权调用拦截次数 |
| `llm_request_duration_seconds{model}` | LLM 延迟 |
| `llm_queue_length` | 限流队列长度 |

审计：每次 Agent 会话、每次工具调用（含被拒绝的越权调用）全量审计，含 agent_id、drill_id、参数、结果、调用方，满足全自动模式下"Agent 做了什么决策、调了什么工具"的完整追溯。

---

## 15. 部署

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: agent-gateway
  namespace: sre-gym-system
spec:
  replicas: 2                      # HPA 弹性，按 LLM 请求队列扩缩
  template:
    spec:
      serviceAccountName: agent-gateway
      priorityClassName: system-cluster-critical
      containers:
        - name: agent-gateway
          image: <private-registry>/sre-gym/agent-gateway:v1.0
          env:
            - { name: MODEL_BACKEND_CONFIG, value: "/config/models.yaml" }
            - { name: REDIS_ADDR, value: "redis.sre-gym-system:6379" }
            - { name: DB_DSN, valueFrom: { secretKeyRef: { name: gateway-db, key: dsn } } }
          resources:
            requests: { cpu: 500m, memory: 512Mi }
            limits:   { cpu: 2,    memory: 2Gi }
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata:
  name: agent-gateway-hpa
  namespace: sre-gym-system
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: agent-gateway }
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Pods
      pods:
        metric: { name: llm_queue_length }
        target: { type: AverageValue, averageValue: "10" }
```

> LLM 后端（如 vLLM）单独部署，需 GPU 节点；隔离环境必须私有化部署。agent-gateway 本身无状态，可弹性扩展。

---

## 16. 开发任务拆解

### 里程碑 1：FC 循环 + 工具注册（约 2.5 周）

- 项目脚手架 + proto + 模型抽象层（先接一个私有模型）
- 工具注册表（注册、查询、授权子集）
- Agent 运行时（Function Calling 多轮循环）
- 工具调用分发（gRPC 转发到下游）+ 授权校验
- RunAgent 接口

**验收**：能注册 chaos-runner 的工具，运行故障决策 Agent，让它经多轮 FC 调用工具完成一次故障决策。

### 里程碑 2：多 Agent + Prompt 管理（约 2 周）

- Agent 配置与编目（规划/压测/故障/诊断四角色）
- 最小权限工具授权（角色隔离）
- Prompt 版本化管理 + 变量注入
- 错误归一、迭代上限保护
- 流式返回（RunAgentStream）

**验收**：四个 Agent 角色都能跑；规划 Agent 拿不到破坏性工具（越权被拒）；Prompt 可版本切换。

### 里程碑 3：模型路由 + RAG + 治理（约 2 周）

- 模型路由（按角色/负载/降级链）
- 知识库 RAG 检索集成
- 限流 + 缓存 + 成本统计
- HPA（按队列长度）
- 全量审计

**验收**：模型可路由和降级；规划 Agent 能检索历史经验；限流和成本统计生效；越权调用被审计。

---

## 17. 测试策略

- 单元：FC 循环各分支（有/无工具调用、达上限）、授权校验、参数 Schema 校验、错误归一
- 集成（kind）：注册多服务工具，端到端跑各 Agent 角色，验证工具正确分发到下游
- 安全：越权工具调用必被拒绝并审计；隔离环境强制私有模型；上下文（drill_id）正确注入防止 Agent 乱传
- 韧性：LLM 后端不可用时降级链生效；下游工具超时/拒绝时错误归一，Agent 能继续
- 自举：杀 agent-gateway 副本，验证无状态可即时接管；进行中会话失败由调用方重试

---

## 附录：与其他服务的关系

| 服务 | 关系 |
|------|------|
| drill-orchestrator | 主要调用方，运行规划 Agent 生成场景 |
| chaos-runner | 注册故障原子工具，被故障决策 Agent 调用 |
| load-runner | 注册 JMX 构造与压测工具，被压测配置 Agent 调用 |
| java-analyzer / analyzer | 注册观测/查询工具，运行诊断 Agent |
| provisioner / collector | 注册只读工具（拓扑、指标）供各 Agent 查询 |
| 知识库 | RAG 检索，提供历史经验 |
| LLM 后端 | 模型抽象层对接，私有化或 API |

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
