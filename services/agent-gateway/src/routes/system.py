"""System / Dashboard endpoints."""

from __future__ import annotations

import logging
from fastapi import APIRouter, HTTPException

from ..models import SystemStatus, ServiceStatus
from .. import k8s_client

logger = logging.getLogger("agent-gateway.routes.system")
router = APIRouter(prefix="/api/v1/system", tags=["system"])


@router.get("/status", response_model=SystemStatus)
async def get_system_status():
    """Aggregate cluster status for the dashboard."""
    try:
        nodes = k8s_client.list_nodes()
        namespaces = k8s_client.list_namespaces()
    except Exception as e:
        logger.warning("K8s unavailable, returning degraded status: %s", e)
        return SystemStatus(cluster_name="unknown", services=[])

    # detect chaos-mesh readiness by checking if chaos-mesh namespace has running pods
    chaos_mesh_ready = any(
        ns["name"] == "chaos-mesh" and ns["pod_count"] > 0
        for ns in namespaces
    )

    # build service list from deployments in sre-gym-system + chaos-mesh
    services: list[ServiceStatus] = []
    try:
        for ns_name in ("sre-gym-system", "chaos-mesh"):
            deps = k8s_client.list_deployments(ns_name)
            for d in deps:
                services.append(ServiceStatus(
                    name=d["name"],
                    namespace=d["namespace"],
                    ready=d["ready_replicas"] >= d["replicas"] and d["replicas"] > 0,
                    replicas=f"{d['ready_replicas']}/{d['replicas']}",
                    version=d["containers"][0]["image"].split(":")[-1] if d["containers"] else "unknown",
                ))
    except Exception as e:
        logger.warning("Failed to list deployments for service status: %s", e)

    # count running drills / active experiments from in-memory store
    from ..store import DRILLS, EXPERIMENTS
    running_drills = sum(1 for d in DRILLS.values() if d.status == "running")
    active_exps = sum(1 for e in EXPERIMENTS.values() if e.phase == "Running")

    return SystemStatus(
        cluster_name="kind-sre-gym",
        node_count=len(nodes),
        namespace_count=len(namespaces),
        running_drills=running_drills,
        active_experiments=active_exps,
        chaos_mesh_ready=chaos_mesh_ready,
        services=services,
    )
