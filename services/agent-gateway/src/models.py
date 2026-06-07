"""Pydantic models shared across API routes.

These match the TypeScript types in web/src/types/index.ts.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


# ---- Agent & LLM ----

class ModelPreference(BaseModel):
    tier: str = "advanced"
    fallback: str = "standard"


class ModelConfig(BaseModel):
    id: str
    name: str
    provider: str  # openai | anthropic | qwen | custom
    model_id: str
    api_base: str
    api_key_ref: str = ""
    max_tokens: int = 4096
    temperature: float = 0.7
    tier: str = "standard"  # advanced | standard | fast
    enabled: bool = True


class AgentDefinition(BaseModel):
    id: str
    name: str
    description: str = ""
    system_prompt_ref: str = ""
    allowed_tools: list[str] = Field(default_factory=list)
    model_preference: ModelPreference = Field(default_factory=ModelPreference)
    max_iterations: int = 8
    output_schema_ref: str | None = None
    enabled: bool = True


class ToolCall(BaseModel):
    id: str
    name: str
    arguments: str
    result: str | None = None
    status: str = "pending"  # pending | running | success | error


class ChatMessage(BaseModel):
    id: str
    role: str  # user | assistant | system | tool
    content: str
    tool_calls: list[ToolCall] | None = None
    timestamp: str
    thinking: str | None = None


class AgentSession(BaseModel):
    id: str
    agent_id: str
    drill_id: str | None = None
    status: str = "active"  # active | completed | error
    messages: list[ChatMessage] = Field(default_factory=list)
    created_at: str
    updated_at: str


class CreateSessionRequest(BaseModel):
    agent_id: str
    drill_id: str | None = None


class SendMessageRequest(BaseModel):
    content: str


# ---- Drill ----

class DrillPhase(BaseModel):
    name: str
    status: str = "pending"
    started_at: str | None = None
    ended_at: str | None = None


class Drill(BaseModel):
    drill_id: str
    name: str
    status: str = "pending"
    target_namespace: str = ""
    created_by: str = ""
    created_at: str = ""
    started_at: str | None = None
    ended_at: str | None = None
    current_phase: str = "pending"
    phases: list[DrillPhase] = Field(default_factory=list)
    agents_involved: list[str] = Field(default_factory=list)
    experiment_count: int = 0
    error_message: str | None = None


# ---- Chaos ----

class GuardrailCheck(BaseModel):
    rule: str
    passed: bool
    detail: str | None = None


class ChaosExperiment(BaseModel):
    experiment_id: str
    drill_id: str
    fault_type: str
    target_namespace: str
    target_selector: dict[str, str] = Field(default_factory=dict)
    phase: str = "Waiting"
    params: dict = Field(default_factory=dict)
    duration: str = ""
    started_at: str | None = None
    ended_at: str | None = None
    crd_name: str = ""
    crd_kind: str = ""
    error_message: str | None = None
    guardrail_checks: list[GuardrailCheck] | None = None


# ---- System ----

class ServiceStatus(BaseModel):
    name: str
    namespace: str
    ready: bool
    replicas: str
    version: str


class SystemStatus(BaseModel):
    cluster_name: str = ""
    node_count: int = 0
    namespace_count: int = 0
    running_drills: int = 0
    active_experiments: int = 0
    chaos_mesh_ready: bool = False
    services: list[ServiceStatus] = Field(default_factory=list)


# ---- Tools ----

class RegisteredTool(BaseModel):
    tool_name: str
    owner_service: str
    endpoint: str = ""
    grpc_method: str = ""
    category: str = ""
    destructive: bool = False
    schema_def: dict = Field(default_factory=dict, alias="schema")
