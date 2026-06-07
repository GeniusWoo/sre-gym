"""Basic API tests — no K8s dependency (mocked)."""

import pytest
from unittest.mock import patch
from fastapi.testclient import TestClient


@pytest.fixture
def client():
    # Patch k8s init so it doesn't try to load a real kubeconfig
    with patch("src.k8s_client._init"):
        from src.main import app
        return TestClient(app)


def test_health(client):
    resp = client.get("/healthz")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


def test_list_agents(client):
    resp = client.get("/api/v1/agents")
    assert resp.status_code == 200
    agents = resp.json()
    assert len(agents) >= 4
    ids = {a["id"] for a in agents}
    assert "planning-agent" in ids
    assert "fault-agent" in ids


def test_list_models(client):
    resp = client.get("/api/v1/models")
    assert resp.status_code == 200
    models = resp.json()
    assert len(models) >= 4
    assert any(m["provider"] == "openai" for m in models)


def test_list_tools(client):
    resp = client.get("/api/v1/tools")
    assert resp.status_code == 200
    tools = resp.json()
    assert len(tools) >= 10
    assert any(t["tool_name"] == "inject_network_fault" for t in tools)


def test_list_drills(client):
    resp = client.get("/api/v1/drills")
    assert resp.status_code == 200
    assert isinstance(resp.json(), list)


def test_list_experiments(client):
    resp = client.get("/api/v1/chaos/experiments")
    assert resp.status_code == 200
    assert isinstance(resp.json(), list)


def test_create_session_and_send_message(client):
    # Create session
    resp = client.post("/api/v1/agent/sessions", json={"agent_id": "fault-agent"})
    assert resp.status_code == 200
    session = resp.json()
    assert session["agent_id"] == "fault-agent"
    assert session["status"] == "active"
    sid = session["id"]

    # Send message
    resp = client.post(
        f"/api/v1/agent/sessions/{sid}/messages",
        json={"content": "注入网络延迟到 drill-demo 命名空间"},
    )
    assert resp.status_code == 200
    msg = resp.json()
    assert msg["role"] == "assistant"
    assert "故障决策 Agent" in msg["content"]


def test_patch_model(client):
    resp = client.patch("/api/v1/models/gpt-4o", json={"temperature": 0.9})
    assert resp.status_code == 200
    assert resp.json()["temperature"] == 0.9
