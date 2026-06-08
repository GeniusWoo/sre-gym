"""Kubernetes API client — thin wrapper over the official Python SDK.

Provides typed helpers to list namespaces, pods, deployments, services, nodes.
Designed to be called from FastAPI route handlers.
"""

from __future__ import annotations

import logging
from typing import Any

from kubernetes import client, config
from kubernetes.client.rest import ApiException

from .config import settings

logger = logging.getLogger("agent-gateway.k8s")

_core: client.CoreV1Api | None = None
_apps: client.AppsV1Api | None = None
_mock_mode: bool = False


def _init() -> None:
    """Lazy-initialise K8s client (in-cluster or kubeconfig).

    Falls back to mock mode when K8s is unreachable (e.g. running on Windows
    without direct cluster access).
    """
    global _core, _apps, _mock_mode
    if _core is not None or _mock_mode:
        return
    try:
        if settings.kubeconfig:
            config.load_kube_config(config_file=settings.kubeconfig)
        else:
            try:
                config.load_incluster_config()
            except config.ConfigException:
                config.load_kube_config()  # fallback to ~/.kube/config
        # Set a short connection timeout via Configuration
        cfg = client.Configuration.get_default_copy()
        cfg.request_timeout = 2  # seconds for connect + read
        client.Configuration.set_default(cfg)
        _core = client.CoreV1Api()
        _apps = client.AppsV1Api()
        # Quick connectivity test
        _core.list_namespace(limit=1, _request_timeout=(1, 2))
        logger.info("K8s client initialised (live cluster)")
    except Exception as e:
        logger.warning("K8s unavailable (%s), falling back to mock mode", e)
        _core = None
        _apps = None
        _mock_mode = True


# ---------- helpers ----------

def _labels_dict(obj: Any) -> dict[str, str]:
    return obj.metadata.labels or {} if obj.metadata.labels else {}


def _age(obj: Any) -> str:
    """Return a human-readable age string from creation timestamp."""
    import datetime as _dt
    if not obj.metadata.creation_timestamp:
        return "unknown"
    delta = _dt.datetime.now(_dt.timezone.utc) - obj.metadata.creation_timestamp
    secs = int(delta.total_seconds())
    if secs < 60:
        return f"{secs}s"
    if secs < 3600:
        return f"{secs // 60}m"
    if secs < 86400:
        return f"{secs // 3600}h"
    return f"{secs // 86400}d"


# ============================================================
# Mock data — returned when K8s is unreachable (dev on Windows)
# ============================================================

_MOCK_NAMESPACES = [
    {"name": "sre-gym-system", "status": "Active", "labels": {"managed-by": "sre-gym"}, "created_at": "5h", "pod_count": 3},
    {"name": "sre-gym-engine", "status": "Active", "labels": {"managed-by": "sre-gym"}, "created_at": "5h", "pod_count": 0},
    {"name": "chaos-mesh", "status": "Active", "labels": {"managed-by": "sre-gym"}, "created_at": "5h", "pod_count": 7},
    {"name": "drill-demo", "status": "Active", "labels": {"managed-by": "sre-gym", "sre-gym/drill-id": "drill-demo-20260607-000001"}, "created_at": "15m", "pod_count": 3},
    {"name": "drill-test-001", "status": "Active", "labels": {"managed-by": "sre-gym", "sre-gym/drill-id": "drill-test-20260607-abc123"}, "created_at": "5h", "pod_count": 2},
    {"name": "default", "status": "Active", "labels": {}, "created_at": "5h", "pod_count": 0},
    {"name": "kube-system", "status": "Active", "labels": {}, "created_at": "5h", "pod_count": 9},
]

def _mock_pod(name: str, ns: str, node: str, ip: str, image: str, age: str = "15m") -> dict:
    cname = name.split("-")[0]
    return {"name": name, "namespace": ns, "status": "Running", "ready": "1/1", "restarts": 0, "node": node, "ip": ip, "age": age, "labels": {"app": cname, "managed-by": "sre-gym"}, "containers": [{"name": cname, "image": image, "ready": True, "restart_count": 0, "state": "running"}]}

_MOCK_PODS = [
    _mock_pod("chaos-runner-868c8f7fb6-5q6wr", "sre-gym-system", "sre-gym-worker2", "10.244.1.2", "sre-gym/chaos-runner:dev", "5h"),
    _mock_pod("postgres-64db96dcbc-f8q46", "sre-gym-system", "sre-gym-worker", "10.244.2.2", "postgres:16-alpine", "5h"),
    _mock_pod("agent-gateway-77d9b4c869-g4j2s", "sre-gym-system", "sre-gym-worker2", "10.244.1.10", "sre-gym/agent-gateway:dev", "10m"),
    _mock_pod("demo-app-7bc7445b86-84fg4", "drill-demo", "sre-gym-worker2", "10.244.1.9", "sre-gym/demo-app:dev", "12m"),
    _mock_pod("demo-app-7bc7445b86-qwhk7", "drill-demo", "sre-gym-worker2", "10.244.1.8", "sre-gym/demo-app:dev", "12m"),
    _mock_pod("demo-app-7bc7445b86-vpfrg", "drill-demo", "sre-gym-worker", "10.244.2.7", "sre-gym/demo-app:dev", "12m"),
    _mock_pod("chaos-controller-manager-7988bc5d9c-4r6sk", "chaos-mesh", "sre-gym-worker", "10.244.2.3", "ghcr.io/chaos-mesh/chaos-mesh:v2.7.1", "5h"),
    _mock_pod("chaos-daemon-d8rq2", "chaos-mesh", "sre-gym-worker2", "10.244.1.7", "ghcr.io/chaos-mesh/chaos-daemon:v2.7.1", "5h"),
]

def _mock_deploy(name: str, ns: str, replicas: int, image: str, strategy: str = "RollingUpdate", age: str = "5h") -> dict:
    return {"name": name, "namespace": ns, "replicas": replicas, "ready_replicas": replicas, "updated_replicas": replicas, "available_replicas": replicas, "strategy": strategy, "age": age, "labels": {"app": name, "managed-by": "sre-gym"}, "conditions": [{"type": "Available", "status": "True", "reason": "MinimumReplicasAvailable", "message": "Deployment has minimum availability."}], "containers": [{"name": name, "image": image}]}

_MOCK_DEPLOYMENTS = [
    _mock_deploy("chaos-runner", "sre-gym-system", 1, "sre-gym/chaos-runner:dev"),
    _mock_deploy("postgres", "sre-gym-system", 1, "postgres:16-alpine", "Recreate"),
    _mock_deploy("agent-gateway", "sre-gym-system", 1, "sre-gym/agent-gateway:dev", age="10m"),
    _mock_deploy("demo-app", "drill-demo", 3, "sre-gym/demo-app:dev", age="12m"),
    _mock_deploy("chaos-controller-manager", "chaos-mesh", 3, "ghcr.io/chaos-mesh/chaos-mesh:v2.7.1"),
    _mock_deploy("chaos-dashboard", "chaos-mesh", 1, "ghcr.io/chaos-mesh/chaos-dashboard:v2.7.1"),
]

_MOCK_SERVICES = [
    {"name": "chaos-runner", "namespace": "sre-gym-system", "type": "ClusterIP", "cluster_ip": "10.96.45.12", "ports": [{"name": "grpc", "port": 9090, "target_port": 9090, "protocol": "TCP"}, {"name": "metrics", "port": 9091, "target_port": 9091, "protocol": "TCP"}], "age": "5h", "selector": {"app": "chaos-runner"}},
    {"name": "agent-gateway", "namespace": "sre-gym-system", "type": "ClusterIP", "cluster_ip": "10.96.78.33", "ports": [{"name": "http", "port": 8000, "target_port": 8000, "protocol": "TCP"}], "age": "10m", "selector": {"app": "agent-gateway"}},
    {"name": "postgres", "namespace": "sre-gym-system", "type": "ClusterIP", "cluster_ip": "10.96.112.8", "ports": [{"name": "pg", "port": 5432, "target_port": 5432, "protocol": "TCP"}], "age": "5h", "selector": {"app": "postgres"}},
    {"name": "demo-app", "namespace": "drill-demo", "type": "ClusterIP", "cluster_ip": "10.96.55.90", "ports": [{"name": "http", "port": 80, "target_port": 8080, "protocol": "TCP"}], "age": "12m", "selector": {"app": "demo-app"}},
    {"name": "chaos-dashboard", "namespace": "chaos-mesh", "type": "NodePort", "cluster_ip": "10.96.88.77", "ports": [{"name": "http", "port": 2333, "target_port": 2333, "protocol": "TCP", "node_port": 31333}], "age": "5h", "selector": {"app.kubernetes.io/component": "chaos-dashboard"}},
]

_MOCK_NODES = [
    {"name": "sre-gym-control-plane", "status": "Ready", "roles": ["control-plane"], "version": "v1.31.2", "os": "linux/amd64", "kernel": "6.6.114-microsoft-standard-WSL2", "container_runtime": "containerd://1.7.18", "cpu_capacity": "20", "memory_capacity": "16Gi", "cpu_usage_pct": 18, "memory_usage_pct": 32, "pod_count": 9, "pod_capacity": 110, "conditions": [{"type": "Ready", "status": "True"}, {"type": "MemoryPressure", "status": "False"}, {"type": "DiskPressure", "status": "False"}], "age": "5h"},
    {"name": "sre-gym-worker", "status": "Ready", "roles": ["worker"], "version": "v1.31.2", "os": "linux/amd64", "kernel": "6.6.114-microsoft-standard-WSL2", "container_runtime": "containerd://1.7.18", "cpu_capacity": "20", "memory_capacity": "16Gi", "cpu_usage_pct": 24, "memory_usage_pct": 41, "pod_count": 5, "pod_capacity": 110, "conditions": [{"type": "Ready", "status": "True"}, {"type": "MemoryPressure", "status": "False"}, {"type": "DiskPressure", "status": "False"}], "age": "5h"},
    {"name": "sre-gym-worker2", "status": "Ready", "roles": ["worker"], "version": "v1.31.2", "os": "linux/amd64", "kernel": "6.6.114-microsoft-standard-WSL2", "container_runtime": "containerd://1.7.18", "cpu_capacity": "20", "memory_capacity": "16Gi", "cpu_usage_pct": 15, "memory_usage_pct": 28, "pod_count": 6, "pod_capacity": 110, "conditions": [{"type": "Ready", "status": "True"}, {"type": "MemoryPressure", "status": "False"}, {"type": "DiskPressure", "status": "False"}], "age": "5h"},
]


# ============================================================
# Public API — live cluster or mock fallback
# ============================================================

# ---------- Namespaces ----------

def list_namespaces() -> list[dict]:
    _init()
    if _mock_mode:
        return _MOCK_NAMESPACES
    assert _core is not None
    nss = _core.list_namespace()
    result = []
    for ns in nss.items:
        pods = _core.list_namespaced_pod(ns.metadata.name)
        result.append({
            "name": ns.metadata.name,
            "status": ns.status.phase,
            "labels": _labels_dict(ns),
            "created_at": _age(ns),
            "pod_count": len(pods.items),
        })
    return result


# ---------- Pods ----------

def list_pods(namespace: str | None = None) -> list[dict]:
    _init()
    if _mock_mode:
        if namespace:
            return [p for p in _MOCK_PODS if p["namespace"] == namespace]
        return _MOCK_PODS
    assert _core is not None
    if namespace:
        pod_list = _core.list_namespaced_pod(namespace)
    else:
        pod_list = _core.list_pod_for_all_namespaces()
    result = []
    for p in pod_list.items:
        containers = []
        for cs in (p.status.container_statuses or []):
            state = "waiting"
            if cs.state.running:
                state = "running"
            elif cs.state.terminated:
                state = "terminated"
            containers.append({
                "name": cs.name,
                "image": cs.image,
                "ready": cs.ready,
                "restart_count": cs.restart_count,
                "state": state,
            })
        total = len(p.spec.containers) if p.spec.containers else 0
        ready_count = sum(1 for c in (p.status.container_statuses or []) if c.ready)
        result.append({
            "name": p.metadata.name,
            "namespace": p.metadata.namespace,
            "status": p.status.phase or "Unknown",
            "ready": f"{ready_count}/{total}",
            "restarts": sum(cs.restart_count for cs in (p.status.container_statuses or [])),
            "node": p.spec.node_name or "",
            "ip": p.status.pod_ip or "",
            "age": _age(p),
            "labels": _labels_dict(p),
            "containers": containers,
        })
    return result


# ---------- Deployments ----------

def list_deployments(namespace: str | None = None) -> list[dict]:
    _init()
    if _mock_mode:
        if namespace:
            return [d for d in _MOCK_DEPLOYMENTS if d["namespace"] == namespace]
        return _MOCK_DEPLOYMENTS
    assert _apps is not None
    if namespace:
        dep_list = _apps.list_namespaced_deployment(namespace)
    else:
        dep_list = _apps.list_deployment_for_all_namespaces()
    result = []
    for d in dep_list.items:
        conditions = []
        for c in (d.status.conditions or []):
            conditions.append({
                "type": c.type,
                "status": c.status,
                "reason": c.reason or "",
                "message": c.message or "",
            })
        containers = [
            {"name": c.name, "image": c.image}
            for c in (d.spec.template.spec.containers or [])
        ]
        strategy = ""
        if d.spec.strategy and d.spec.strategy.type:
            strategy = d.spec.strategy.type
        result.append({
            "name": d.metadata.name,
            "namespace": d.metadata.namespace,
            "replicas": d.spec.replicas or 0,
            "ready_replicas": d.status.ready_replicas or 0,
            "updated_replicas": d.status.updated_replicas or 0,
            "available_replicas": d.status.available_replicas or 0,
            "strategy": strategy,
            "age": _age(d),
            "labels": _labels_dict(d),
            "conditions": conditions,
            "containers": containers,
        })
    return result


# ---------- Services ----------

def list_services(namespace: str | None = None) -> list[dict]:
    _init()
    if _mock_mode:
        if namespace:
            return [s for s in _MOCK_SERVICES if s["namespace"] == namespace]
        return _MOCK_SERVICES
    assert _core is not None
    if namespace:
        svc_list = _core.list_namespaced_service(namespace)
    else:
        svc_list = _core.list_service_for_all_namespaces()
    result = []
    for s in svc_list.items:
        ports = []
        for p in (s.spec.ports or []):
            port_info: dict[str, Any] = {
                "name": p.name or "",
                "port": p.port,
                "target_port": int(p.target_port) if p.target_port else p.port,
                "protocol": p.protocol or "TCP",
            }
            if p.node_port:
                port_info["node_port"] = p.node_port
            ports.append(port_info)
        result.append({
            "name": s.metadata.name,
            "namespace": s.metadata.namespace,
            "type": s.spec.type or "ClusterIP",
            "cluster_ip": s.spec.cluster_ip or "",
            "ports": ports,
            "age": _age(s),
            "selector": s.spec.selector or {},
        })
    return result


# ---------- Nodes ----------

def list_nodes() -> list[dict]:
    _init()
    if _mock_mode:
        return _MOCK_NODES
    assert _core is not None
    node_list = _core.list_node()
    result = []
    for n in node_list.items:
        roles = []
        for lbl, val in (_labels_dict(n)).items():
            if lbl.startswith("node-role.kubernetes.io/"):
                roles.append(lbl.split("/")[1])
        if not roles:
            roles = ["worker"]
        status = "NotReady"
        conditions = []
        for c in (n.status.conditions or []):
            conditions.append({"type": c.type, "status": c.status})
            if c.type == "Ready" and c.status == "True":
                status = "Ready"
        cap = n.status.capacity or {}
        ni = n.status.node_info
        os_str = f"{ni.operating_system}/{ni.architecture}" if ni else ""
        kernel = ni.kernel_version if ni else ""
        runtime = ni.container_runtime_version if ni else ""
        version = ni.kubelet_version if ni else ""
        pods = _core.list_pod_for_all_namespaces(field_selector=f"spec.nodeName={n.metadata.name}")
        pod_count = len(pods.items)
        result.append({
            "name": n.metadata.name,
            "status": status,
            "roles": roles,
            "version": version,
            "os": os_str,
            "kernel": kernel,
            "container_runtime": runtime,
            "cpu_capacity": cap.get("cpu", "0"),
            "memory_capacity": cap.get("memory", "0"),
            "cpu_usage_pct": 0,
            "memory_usage_pct": 0,
            "pod_count": pod_count,
            "pod_capacity": int(cap.get("pods", "110")),
            "conditions": conditions,
            "age": _age(n),
        })
    return result
