"""Kubernetes resource endpoints — proxied from the real cluster API."""

from __future__ import annotations

import logging
from fastapi import APIRouter, Query

from .. import k8s_client

logger = logging.getLogger("agent-gateway.routes.k8s")
router = APIRouter(prefix="/api/v1/k8s", tags=["k8s"])


@router.get("/namespaces")
async def namespaces():
    return k8s_client.list_namespaces()


@router.get("/pods")
async def pods(namespace: str | None = Query(None)):
    return k8s_client.list_pods(namespace)


@router.get("/deployments")
async def deployments(namespace: str | None = Query(None)):
    return k8s_client.list_deployments(namespace)


@router.get("/services")
async def services(namespace: str | None = Query(None)):
    return k8s_client.list_services(namespace)


@router.get("/nodes")
async def nodes():
    return k8s_client.list_nodes()
