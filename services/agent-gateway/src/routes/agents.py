"""Agent definition and session management endpoints."""

from __future__ import annotations

import logging
from fastapi import APIRouter, HTTPException

from ..models import (
    AgentDefinition, AgentSession, ChatMessage,
    CreateSessionRequest, SendMessageRequest,
)
from .. import store

logger = logging.getLogger("agent-gateway.routes.agents")
router = APIRouter(prefix="/api/v1", tags=["agents"])


# ---- Agent definitions ----

@router.get("/agents", response_model=list[AgentDefinition])
async def list_agents():
    return list(store.AGENTS.values())


@router.get("/agents/{agent_id}", response_model=AgentDefinition)
async def get_agent(agent_id: str):
    if agent_id not in store.AGENTS:
        raise HTTPException(404, f"Agent {agent_id} not found")
    return store.AGENTS[agent_id]


@router.patch("/agents/{agent_id}", response_model=AgentDefinition)
async def update_agent(agent_id: str, patch: dict):
    if agent_id not in store.AGENTS:
        raise HTTPException(404, f"Agent {agent_id} not found")
    agent = store.AGENTS[agent_id]
    data = agent.model_dump()
    data.update({k: v for k, v in patch.items() if v is not None})
    store.AGENTS[agent_id] = AgentDefinition(**data)
    return store.AGENTS[agent_id]


# ---- Sessions ----

@router.get("/agent/sessions", response_model=list[AgentSession])
async def list_sessions():
    return list(store.SESSIONS.values())


@router.get("/agent/sessions/{session_id}", response_model=AgentSession)
async def get_session(session_id: str):
    if session_id not in store.SESSIONS:
        raise HTTPException(404, f"Session {session_id} not found")
    return store.SESSIONS[session_id]


@router.post("/agent/sessions", response_model=AgentSession)
async def create_session(req: CreateSessionRequest):
    if req.agent_id not in store.AGENTS:
        raise HTTPException(400, f"Unknown agent: {req.agent_id}")
    session = store.create_session(req.agent_id, req.drill_id)
    logger.info("Created session %s for agent %s", session.id, req.agent_id)
    return session


@router.post("/agent/sessions/{session_id}/messages", response_model=ChatMessage)
async def send_message(session_id: str, req: SendMessageRequest):
    if session_id not in store.SESSIONS:
        raise HTTPException(404, f"Session {session_id} not found")

    # Record user message
    user_msg = store.add_message(session_id, "user", req.content)

    # TODO: Replace with real Agent FC loop (LLM call → tool dispatch → loop)
    # For now, return a simulated assistant response
    agent_id = store.SESSIONS[session_id].agent_id
    agent = store.AGENTS.get(agent_id)
    agent_name = agent.name if agent else agent_id

    reply_content = (
        f"[{agent_name}] 收到您的指令，正在分析中...\n\n"
        f"（当前为 Demo 模式，实际 Agent FC 循环尚未接入 LLM。"
        f"接入后将自动调用工具：{', '.join(agent.allowed_tools) if agent else 'N/A'}）"
    )
    assistant_msg = store.add_message(session_id, "assistant", reply_content)
    return assistant_msg
