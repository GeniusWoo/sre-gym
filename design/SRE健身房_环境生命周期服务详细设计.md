# SRE 健身房 · 环境生命周期服务详细设计（env-manager + provisioner）

**版本** v1.0（开发实现版）
**适用范围** 环境编排基于 K8s + Helm + Operator；中间件全部容器化运行
**配套文档** 《整体方案设计》（第 6/7 章）《微服务架构方案》《演练编排服务详细设计》
**状态** 待开发

---

## 目录

1. [设计目标与职责划分](#1-设计目标与职责划分)
2. [两服务协作模型](#2-两服务协作模型)
3. [env-manager：租约控制面](#3-env-manager租约控制面)
   - 3.1 DrillEnvironment CRD
   - 3.2 租约状态机与 Controller
   - 3.3 复用决策
   - 3.4 配额与成本核算
4. [provisioner：中间件供给执行](#4-provisioner中间件供给执行)
   - 4.1 供给流水线
   - 4.2 Operator 编排
   - 4.3 沙箱初始化
   - 4.4 配置注入
   - 4.5 外部依赖 Mock
5. [gRPC 接口与事件](#5-grpc-接口与事件)
6. [数据模型](#6-数据模型)
7. [RBAC 与部署](#7-rbac-与部署)
8. [开发任务拆解](#8-开发任务拆解)
9. [测试策略](#9-测试策略)

---

## 1. 设计目标与职责划分

演练环境的生命周期由两个服务协作完成，职责严格分离：

| 服务 | 定位 | 负责 |
|------|------|------|
| `env-manager` | 控制面（决策） | 租约管理、状态机、复用决策、配额、成本核算 |
| `provisioner` | 执行面（干活） | 对接 Operator 拉中间件、沙箱初始化、配置注入、外部 Mock |

> **为什么拆两个**：租约决策是轻量、有状态的控制逻辑（环境活多久、能否复用、配额够不够）；中间件供给是重负载、可弹性的执行逻辑（拉 Pod、同步数据、注入配置）。拆开后各自独立扩缩——多个演练并发新建环境时，provisioner 可弹性扩容，而 env-manager 保持稳定的控制面。

本文档对应《整体方案设计》第 6 章（环境部署、租约、配额、镜像）和第 7 章（中间件沙箱配置）的工程化落地。

---

## 2. 两服务协作模型

```
orchestrator 请求环境（drill.created 事件 / gRPC）
        │
        ▼
env-manager 租约决策
        │
   ┌────┴─────────┐
   ▼              ▼
有可复用环境     无可复用 → 委托 provisioner 新建
（Retained）         │
   │                ▼
   │         provisioner 供给流水线
   │         （Operator 拉中间件 → 初始化 → 配置注入）
   │                │
   └────────┬───────┘
            ▼
     环境就绪，env-manager 更新租约状态
            │
            ▼
   发 env.ready 事件 → orchestrator 进入执行
```

关键交互：env-manager 决定"要不要新建"，provisioner 执行"怎么建"。复用场景下 provisioner 可能完全不被调用（直接唤醒 Retained 环境）。

---

## 3. env-manager：租约控制面

对应《整体方案设计》6.6/6.7 的工程实现。

### 3.1 DrillEnvironment CRD

环境是声明式资源，用 CRD 管理（定义见整体方案 6.6）。env-manager 是该 CRD 的唯一写入方。

```yaml
apiVersion: sre-gym.io/v1
kind: DrillEnvironment
metadata:
  name: order-service-env
  namespace: drill-order-service-a3f2
spec:
  owner: team-order
  middleware:
    - { type: mysql, version: "8.0" }
    - { type: kafka, version: "3.6" }
    - { type: redis, version: "7.2" }
  lifecycle:
    policy: retain-on-idle          # auto-release | retain-on-idle | pinned
    ttl: 72h
    pinned: false
status:
  phase: Active                     # Provisioning/Active/Idle/Retained/Terminating
  lastActiveAt: "2025-06-02T10:30:00Z"
  middlewareReady: true
  costEstimate: "¥4.2/小时"
```

### 3.2 租约状态机与 Controller

状态流转（详见整体方案 6.6）：

```
Provisioning → Active → Idle ──┬─→ Retained（缩容驻留）─→（唤醒）→ Active
                                └─→ Terminating（归档+删除）
```

Controller reconcile 逻辑（整体方案 6.6 已给核心代码），关键行为：

| 触发 | 行为 |
|------|------|
| TTL 到期 + auto-release | 调 provisioner 清理 → 删 Namespace |
| TTL 到期 + retain-on-idle | 中间件 StatefulSet 缩容到 0，保留 PVC（成本趋近 0） |
| pinned | 永不自动回收 |
| 临近 TTL（80%） | 通知 owner 续约 |
| 再次演练（Retained → Active） | 把副本拉回，数据仍在，秒级复用 |

### 3.3 复用决策

env-manager 收到环境请求时，先判断能否复用，避免重复重建：

```go
func (m *EnvManager) ResolveEnvironment(req *EnvRequest) (*EnvDecision, error) {
    // 1. 查该服务是否有 Retained 环境且中间件规格匹配
    existing := m.findReusableEnv(req.Service, req.MiddlewareSpec)
    if existing != nil && m.specMatches(existing, req) {
        // 复用：唤醒 Retained 环境（副本拉回）
        m.wakeUp(existing)           // 委托 provisioner 仅做"拉回副本 + 健康检查"
        return &EnvDecision{Action: "reuse", Env: existing}, nil
    }

    // 2. 无可复用 → 配额检查后新建
    if err := m.checkQuota(req.Owner); err != nil {
        return nil, err
    }
    return &EnvDecision{Action: "provision", Spec: req}, nil  // 委托 provisioner 全新建
}
```

复用判据：同服务 + 中间件类型与版本一致 + 环境处于 Retained/Idle。规格不匹配（如版本升级了）则重建。

### 3.4 配额与成本核算

对应整体方案 6.7。env-manager 负责：

- 创建环境前检查 owner/团队配额（ResourceQuota 之上的逻辑配额）
- 维护集群级总量视图：所有 Retained 环境占用、各团队用量、长期 pinned 但久未演练的环境
- 成本核算：按 CPU/内存/存储/GPU 占用时长估算每个环境成本，供成本看板和演练总成本（与 agent-gateway 的 LLM 成本合并）

```go
func (m *EnvManager) EstimateCost(env *DrillEnvironment) Cost {
    // 按中间件规格 + 运行时长估算；Retained 状态只算存储成本
    if env.Status.Phase == "Retained" {
        return m.storageCost(env)            // 缩容后仅 PVC 存储成本
    }
    return m.computeCost(env) + m.storageCost(env)
}
```

---

## 4. provisioner：中间件供给执行

对应《整体方案设计》第 7 章的工程实现。

### 4.1 供给流水线

被 env-manager 委托新建时，执行 6 步流水线（整体方案 6.2）：

```
① 拓扑发现 → ② 规格推导 → ③ Operator 拉中间件
                                      │
⑥ 健康验证 ← ⑤ 配置注入 ← ④ 沙箱初始化（Schema/数据/预热）
     │
     ▼
通知 env-manager 环境就绪
```

```go
func (p *Provisioner) Provision(ctx context.Context, spec *EnvSpec) error {
    topo := p.discoverTopology(spec.Service)            // ① 拓扑发现
    sized := p.deriveSpecs(topo)                        // ② 规格推导（生产 1/4~1/8）
    sandboxes := map[string]*SandboxInstance{}
    for _, mw := range sized.Middleware {
        inst := p.provisionMiddleware(mw)               // ③ Operator 拉起
        p.initializeSandbox(mw, inst)                   // ④ 初始化
        sandboxes[mw.Type] = inst
    }
    p.injectConfig(spec.App, sandboxes)                 // ⑤ 配置注入
    p.provisionExternalMocks(topo.ExternalDeps)         // 外部 Mock
    p.deployApp(spec.App)
    p.healthCheck(spec)                                 // ⑥ 健康验证
    p.notifyReady(spec.DrillID)
    return nil
}
```

### 4.2 Operator 编排

对接各中间件 Operator（选型见整体方案 6.1 与微服务架构第 1 章）。provisioner 不直接管 Pod，而是创建 Operator 的 CR，由 Operator 负责拉起和自愈。

```go
// 以 MySQL 为例：创建 Operator CR，而非直接 StatefulSet
func (p *Provisioner) provisionMySQL(mw MiddlewareSpec) *SandboxInstance {
    cr := buildMySQLCR(mw, p.drillNS)   // Oracle MySQL Operator 的 InnoDBCluster CR
    p.k8s.Apply(cr)
    p.waitOperatorReady(cr, timeout=3*time.Minute)
    return &SandboxInstance{Host: cr.ServiceDNS(), Port: 3306, ...}
}
```

各中间件的 CR 构造、规格缩容、模式对齐细节见整体方案 7.1~7.4。镜像地址由镜像重写 Webhook 自动处理（整体方案 6.8），provisioner 用官方镜像名即可。

### 4.3 沙箱初始化

对应整体方案 7.1~7.3，按中间件类型做差异化初始化：

| 中间件 | 初始化动作 |
|--------|-----------|
| MySQL | Schema 同步（仅结构）+ 脱敏种子数据 |
| Redis | 热 Key 预热（防演练初期 Cache Miss 干扰） |
| Kafka | Topic 结构镜像 + 演练专用 ConsumerGroup（drill 前缀隔离） |
| Elasticsearch | Index Mapping 同步 + 少量测试文档 |
| MongoDB | 集合结构 + Faker 种子文档 |

脱敏是硬要求：手机号/身份证/姓名等用 Faker 生成或列级脱敏，绝不导生产真实数据。

### 4.4 配置注入

对应整体方案 7.5。用 LLM 语义识别应用配置中的中间件连接串（不依赖固定 key 名），替换为沙箱地址。

```go
func (p *Provisioner) injectConfig(app *AppSpec, sandboxes map[string]*SandboxInstance) {
    cm := p.cloneConfigMap(app.Name, app.ProdNS, p.drillNS)
    // LLM 语义识别连接串（经 agent-gateway 调用，不直连 LLM）
    refs := p.agentGateway.RunAgent("config-parser-agent", cm.Data)
    for _, ref := range refs {
        sandbox := sandboxes[ref.Type]
        cm.Data[ref.Key] = rewriteConnString(ref.Original, sandbox)
    }
    if app.UsesNacos {
        p.syncNacosConfig(cm.Data, sandboxes["nacos"])
    }
    p.k8s.Apply(cm)
}
```

> 配置解析的 LLM 调用也走 agent-gateway（注册为 config-parser-agent），不直连 LLM，与全局 Agent 治理一致。

### 4.5 外部依赖 Mock

对应整体方案 7.6。从流量录制提取外部 HTTP 调用，用 WireMock 自动生成 Mock 桩，CoreDNS 劫持外部域名到 WireMock，避免演练产生真实外部调用。

---

## 5. gRPC 接口与事件

### 5.1 env-manager 接口

```protobuf
service EnvManager {
  rpc RequestEnvironment(EnvRequest) returns (EnvDecision);   // 申请（含复用决策）
  rpc GetEnvironment(GetEnvRequest) returns (DrillEnvironment);
  rpc UpdateLifecycle(LifecycleUpdate) returns (UpdateResponse); // 改租约策略/续约/pin
  rpc ReleaseEnvironment(ReleaseRequest) returns (ReleaseResponse); // 主动释放
  rpc ListEnvironments(ListRequest) returns (EnvList);          // 总量看板
}

message EnvRequest {
  string drill_id  = 1;
  string service   = 2;
  repeated MiddlewareSpec middleware = 3;
  LifecyclePolicy lifecycle = 4;
  string owner     = 5;
}
```

### 5.2 provisioner 接口

```protobuf
service Provisioner {
  rpc Provision(ProvisionRequest) returns (ProvisionResponse);    // 全新建
  rpc WakeUp(WakeUpRequest) returns (WakeUpResponse);             // 唤醒 Retained
  rpc Teardown(TeardownRequest) returns (TeardownResponse);       // 清理
  rpc QueryServiceTopology(TopologyRequest) returns (Topology);   // 注册到 agent-gateway 的只读工具
  rpc GetMiddlewareConfig(ConfigRequest) returns (MiddlewareConfig); // 同上
}
```

> `QueryServiceTopology` / `GetMiddlewareConfig` 作为只读工具注册到 agent-gateway，供规划 Agent 查询拓扑。

### 5.3 事件

| 事件 | 方向 | 说明 |
|------|------|------|
| `drill.created` | env-manager 订阅 | 触发环境准备 |
| `env.ready` | env-manager 发布 | 环境就绪，orchestrator 进入执行 |
| `env.idle` / `env.terminated` | env-manager 发布 | 租约状态变更 |
| `drill.finished` | env-manager 订阅 | 按租约策略处理（释放/保留） |

---

## 6. 数据模型

```sql
-- env-manager
CREATE TABLE drill_environments (
    id              VARCHAR(128) PRIMARY KEY,   -- 对应 CRD name
    drill_id        VARCHAR(64),
    namespace       VARCHAR(128) NOT NULL,
    service         VARCHAR(128) NOT NULL,
    owner           VARCHAR(128),
    middleware      JSONB        NOT NULL,       -- 中间件规格
    lifecycle_policy VARCHAR(24),                -- auto-release/retain-on-idle/pinned
    ttl_hours       INTEGER,
    pinned          BOOLEAN DEFAULT false,
    phase           VARCHAR(24)  NOT NULL,
    last_active_at  TIMESTAMPTZ,
    cost_estimate   NUMERIC,
    created_at      TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX idx_env_service_phase ON drill_environments(service, phase);  -- 复用查询

-- provisioner
CREATE TABLE provision_tasks (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    drill_id     VARCHAR(64),
    env_id       VARCHAR(128),
    action       VARCHAR(16),    -- provision/wakeup/teardown
    middleware_status JSONB,     -- 各中间件就绪状态
    phase        VARCHAR(16),    -- running/ready/failed
    error        TEXT,
    started_at   TIMESTAMPTZ DEFAULT now(),
    finished_at  TIMESTAMPTZ
);
```

---

## 7. RBAC 与部署

### 7.1 RBAC

| 服务 | 权限 |
|------|------|
| env-manager | DrillEnvironment CRD 读写；Namespace 创建/删除；ResourceQuota 创建 |
| provisioner | 各中间件 Operator 的 CR 读写；ConfigMap/Secret/Service 读写（drill-* Namespace）；读生产配置（只读，做 Schema/配置克隆） |

> provisioner 对生产只有**只读**权限（克隆 Schema 和配置用），绝不写生产。写操作全部限定在 drill-* Namespace。

### 7.2 部署

```yaml
# env-manager：固定副本（控制面），含租约 Controller（leader 选举）
apiVersion: apps/v1
kind: Deployment
metadata: { name: env-manager, namespace: sre-gym-system }
spec:
  replicas: 2
  template:
    spec:
      serviceAccountName: env-manager
      priorityClassName: system-cluster-critical
      containers:
        - name: env-manager
          image: <private-registry>/sre-gym/env-manager:v1.0
---
# provisioner：HPA 弹性（多演练并发新建时扩容）
apiVersion: apps/v1
kind: Deployment
metadata: { name: provisioner, namespace: sre-gym-system }
spec:
  replicas: 2
  template:
    spec:
      serviceAccountName: provisioner
      containers:
        - name: provisioner
          image: <private-registry>/sre-gym/provisioner:v1.0
---
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: provisioner-hpa, namespace: sre-gym-system }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: provisioner }
  minReplicas: 2
  maxReplicas: 8
  metrics:
    - type: Pods
      pods: { metric: { name: pending_provision_tasks }, target: { type: AverageValue, averageValue: "2" } }
```

---

## 8. 开发任务拆解

### 里程碑 1：env-manager 租约核心（约 2 周）

- DrillEnvironment CRD 定义 + 生成 client
- 租约 Controller（状态机 + reconcile + TTL 回收）
- 复用决策逻辑
- 配额检查
- RequestEnvironment / UpdateLifecycle / ReleaseEnvironment 接口

**验收**：环境租约状态机可用；TTL 到期按策略回收/缩容；可复用 Retained 环境。

### 里程碑 2：provisioner 单中间件供给（约 2.5 周）

- 供给流水线骨架
- MySQL Operator 编排 + Schema 同步 + 脱敏种子
- 配置注入（接 agent-gateway 的 config-parser-agent）
- 健康验证
- Provision / Teardown 接口
- 拓扑查询工具注册到 agent-gateway

**验收**：能为含 MySQL 的服务全自动搭建沙箱，配置正确指向沙箱，应用健康启动。

### 里程碑 3：多中间件 + 复用 + Mock（约 2 周）

- Redis（热 Key 预热）+ Kafka（Topic 镜像）Operator 编排
- WakeUp（唤醒 Retained 环境）
- 外部依赖 WireMock + CoreDNS 劫持
- 成本核算 + 总量看板（ListEnvironments）

**验收**：MySQL+Redis+Kafka 组合环境就绪 ≤ 8 分钟；Retained 环境秒级唤醒复用；外部调用被 Mock。

---

## 9. 测试策略

- 单元：租约状态机流转、复用判据、配额检查、各中间件 CR 构造
- 集成（kind）：装好各 Operator，端到端供给 MySQL+Redis+Kafka 环境并健康验证
- 复用：验证 Retained 环境唤醒后数据仍在、规格不匹配时重建
- 回收：TTL 到期 auto-release 删干净、retain-on-idle 正确缩容保留 PVC
- 隔离：验证 provisioner 无法写生产；演练流量不出沙箱（NetworkPolicy）
- 自举：杀 env-manager leader，Controller 接管不丢回收任务

---

## 附录：与其他服务的关系

| 服务 | 关系 |
|------|------|
| drill-orchestrator | 请求环境、按 drill.finished 触发租约处理 |
| provisioner ↔ env-manager | env-manager 决策，provisioner 执行 |
| agent-gateway | provisioner 注册拓扑/配置只读工具；配置解析走 config-parser-agent |
| chaos-runner / load-runner | 在 provisioner 备好的环境内操作 |
| java-analyzer | provisioner 拉 Java 应用时注入探针 sidecar |
| 各中间件 Operator | provisioner 创建 CR，Operator 负责拉起自愈 |

---

*文档版本：v1.0（开发实现版）*
*维护团队：SRE 平台工程组*
