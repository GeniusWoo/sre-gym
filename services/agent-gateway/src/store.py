"""In-memory store for agent definitions, model configs, sessions, drills, experiments.

This is a simple in-process store for dev/demo. In production these would be
backed by PostgreSQL + Redis.
"""

from __future__ import annotations

import uuid
from datetime import datetime, timezone
from copy import deepcopy

from .models import (
    AgentDefinition, ModelConfig, ModelPreference, AgentSession,
    ChatMessage, Drill, DrillPhase, ChaosExperiment, GuardrailCheck,
    RegisteredTool,
)

# ============================================================
# Agent Definitions
# ============================================================

AGENTS: dict[str, AgentDefinition] = {
    "planning-agent": AgentDefinition(
        id="planning-agent",
        name="演练规划 Agent",
        description="基于服务拓扑和历史记录生成演练场景，只使用只读工具",
        system_prompt_ref="prompts/planning/v3",
        allowed_tools=["query_service_topology", "search_knowledge_base"],
        model_preference=ModelPreference(tier="advanced", fallback="standard"),
        max_iterations=8,
        output_schema_ref="schemas/scenario_list",
        enabled=True,
    ),
    "fault-agent": AgentDefinition(
        id="fault-agent",
        name="故障决策 Agent",
        description="选择故障原子与参数、实施梯度注入策略",
        system_prompt_ref="prompts/fault/v2",
        allowed_tools=["inject_network_fault", "inject_pod_fault", "inject_stress_fault", "recover_fault", "get_experiment_status"],
        model_preference=ModelPreference(tier="advanced", fallback="standard"),
        max_iterations=12,
        enabled=True,
    ),
    "load-agent": AgentDefinition(
        id="load-agent",
        name="压测配置 Agent",
        description="生成 JMX 脚本、推导压测参数、启停压测任务",
        system_prompt_ref="prompts/loadtest/v1",
        allowed_tools=["create_thread_group", "add_http_sampler", "start_load_test", "stop_load_test", "get_load_test_report"],
        model_preference=ModelPreference(tier="standard", fallback="fast"),
        max_iterations=10,
        enabled=True,
    ),
    "diagnosis-agent": AgentDefinition(
        id="diagnosis-agent",
        name="诊断分析 Agent",
        description="分析运行态数据，生成代码级可用性建议",
        system_prompt_ref="prompts/diagnosis/v2",
        allowed_tools=["get_runtime_data", "search_knowledge_base"],
        model_preference=ModelPreference(tier="advanced", fallback="standard"),
        max_iterations=6,
        enabled=False,
    ),
}

# ============================================================
# Model Configs
# ============================================================

MODELS: dict[str, ModelConfig] = {
    "gpt-4o": ModelConfig(
        id="gpt-4o", name="GPT-4o", provider="openai",
        model_id="gpt-4o-2024-08-06", api_base="https://api.openai.com/v1",
        api_key_ref="secret/openai-key", max_tokens=4096, temperature=0.7,
        tier="advanced", enabled=True,
    ),
    "claude-sonnet": ModelConfig(
        id="claude-sonnet", name="Claude 3.5 Sonnet", provider="anthropic",
        model_id="claude-sonnet-4-20250514", api_base="https://api.anthropic.com",
        api_key_ref="secret/anthropic-key", max_tokens=8192, temperature=0.5,
        tier="advanced", enabled=False,
    ),
    "qwen-72b": ModelConfig(
        id="qwen-72b", name="Qwen2.5-72B (私有化)", provider="qwen",
        model_id="Qwen2.5-72B-Instruct", api_base="http://vllm.internal:8000/v1",
        api_key_ref="secret/qwen-key", max_tokens=4096, temperature=0.6,
        tier="standard", enabled=True,
    ),
    "qwen-7b-fast": ModelConfig(
        id="qwen-7b-fast", name="Qwen2.5-7B (快速)", provider="qwen",
        model_id="Qwen2.5-7B-Instruct", api_base="http://vllm.internal:8000/v1",
        api_key_ref="secret/qwen-key", max_tokens=2048, temperature=0.3,
        tier="fast", enabled=True,
    ),
}

# ============================================================
# Tool Registry
# ============================================================

TOOLS: list[RegisteredTool] = [
    RegisteredTool(tool_name="inject_network_fault", owner_service="chaos-runner", endpoint="chaos-runner.sre-gym-system:9090", grpc_method="ChaosRunner.InjectFault", category="fault_atom", destructive=True, schema={"type": "object", "properties": {"namespace": {"type": "string"}, "fault_type": {"type": "string", "enum": ["NETWORK_DELAY", "NETWORK_LOSS", "NETWORK_PARTITION"]}}}),
    RegisteredTool(tool_name="inject_pod_fault", owner_service="chaos-runner", endpoint="chaos-runner.sre-gym-system:9090", grpc_method="ChaosRunner.InjectFault", category="fault_atom", destructive=True, schema={}),
    RegisteredTool(tool_name="inject_stress_fault", owner_service="chaos-runner", endpoint="chaos-runner.sre-gym-system:9090", grpc_method="ChaosRunner.InjectFault", category="fault_atom", destructive=True, schema={}),
    RegisteredTool(tool_name="recover_fault", owner_service="chaos-runner", endpoint="chaos-runner.sre-gym-system:9090", grpc_method="ChaosRunner.RecoverFault", category="fault_recovery", destructive=False, schema={}),
    RegisteredTool(tool_name="get_experiment_status", owner_service="chaos-runner", endpoint="chaos-runner.sre-gym-system:9090", grpc_method="ChaosRunner.GetExperimentStatus", category="query", destructive=False, schema={}),
    RegisteredTool(tool_name="query_service_topology", owner_service="provisioner", endpoint="provisioner.sre-gym-system:9090", grpc_method="Provisioner.GetTopology", category="query", destructive=False, schema={}),
    RegisteredTool(tool_name="search_knowledge_base", owner_service="analyzer", endpoint="analyzer.sre-gym-system:9090", grpc_method="Analyzer.SearchKnowledge", category="query", destructive=False, schema={}),
    RegisteredTool(tool_name="start_load_test", owner_service="load-runner", endpoint="load-runner.sre-gym-system:9090", grpc_method="LoadRunner.StartTest", category="load_test", destructive=True, schema={}),
    RegisteredTool(tool_name="stop_load_test", owner_service="load-runner", endpoint="load-runner.sre-gym-system:9090", grpc_method="LoadRunner.StopTest", category="load_control", destructive=False, schema={}),
    RegisteredTool(tool_name="get_runtime_data", owner_service="java-analyzer", endpoint="java-analyzer.sre-gym-system:9090", grpc_method="JavaAnalyzer.GetRuntimeData", category="query", destructive=False, schema={}),
]

# ============================================================
# Sessions (in-memory)
# ============================================================

SESSIONS: dict[str, AgentSession] = {}


def create_session(agent_id: str, drill_id: str | None = None) -> AgentSession:
    sid = f"sess-{uuid.uuid4().hex[:8]}"
    now = datetime.now(timezone.utc).isoformat()
    session = AgentSession(
        id=sid, agent_id=agent_id, drill_id=drill_id,
        status="active", messages=[], created_at=now, updated_at=now,
    )
    SESSIONS[sid] = session
    return session


def add_message(session_id: str, role: str, content: str) -> ChatMessage:
    session = SESSIONS[session_id]
    msg = ChatMessage(
        id=f"msg-{uuid.uuid4().hex[:8]}",
        role=role,
        content=content,
        timestamp=datetime.now(timezone.utc).isoformat(),
    )
    session.messages.append(msg)
    session.updated_at = msg.timestamp
    return msg


# ============================================================
# Drills (in-memory demo data)
# ============================================================

_now = datetime.now(timezone.utc).isoformat()

DRILLS: dict[str, Drill] = {
    "drill-chaos-20260607-abc123": Drill(
        drill_id="drill-chaos-20260607-abc123",
        name="网络延迟容错演练",
        status="running",
        target_namespace="drill-test-001",
        created_by="admin",
        created_at=_now,
        started_at=_now,
        current_phase="fault_injection",
        phases=[
            DrillPhase(name="environment_setup", status="completed"),
            DrillPhase(name="baseline_load", status="completed"),
            DrillPhase(name="fault_injection", status="running"),
            DrillPhase(name="observation", status="pending"),
            DrillPhase(name="recovery", status="pending"),
            DrillPhase(name="analysis", status="pending"),
        ],
        agents_involved=["planning-agent", "fault-agent"],
        experiment_count=1,
    ),
}

# ============================================================
# Chaos Experiments (in-memory demo data)
# ============================================================

EXPERIMENTS: dict[str, ChaosExperiment] = {
    "exp-001-net-delay": ChaosExperiment(
        experiment_id="exp-001-net-delay",
        drill_id="drill-chaos-20260607-abc123",
        fault_type="NETWORK_DELAY",
        target_namespace="drill-test-001",
        target_selector={"app": "demo-app"},
        phase="Running",
        params={"latency": "200ms", "jitter": "50ms"},
        duration="120s",
        started_at=_now,
        crd_name="sre-gym-exp-001-net-delay",
        crd_kind="NetworkChaos",
        guardrail_checks=[
            GuardrailCheck(rule="namespace_prefix", passed=True),
            GuardrailCheck(rule="namespace_label", passed=True),
            GuardrailCheck(rule="drill_id_match", passed=True),
            GuardrailCheck(rule="concurrent_limit", passed=True, detail="1/5"),
            GuardrailCheck(rule="mode_downgrade", passed=True),
            GuardrailCheck(rule="duration_cap", passed=True, detail="120s <= 300s"),
        ],
    ),
}
