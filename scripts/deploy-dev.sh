#!/usr/bin/env bash
#
# deploy-dev.sh — Build and deploy demo-app + agent-gateway to the local kind cluster.
#
# Usage (run from repo root inside WSL):
#   bash scripts/deploy-dev.sh
#
# Prerequisites:
#   - kind cluster "sre-gym" running
#   - Docker available
#
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CLUSTER="sre-gym"

echo "============================================"
echo " SRE Gym — Dev Deploy (kind: $CLUSTER)"
echo "============================================"

# ── 1. Build demo-app ──────────────────────────────────────
echo ""
echo "▶ [1/6] Building demo-app Docker image..."
docker build \
  -t sre-gym/demo-app:dev \
  -f "$REPO_ROOT/demo-app/Dockerfile" \
  "$REPO_ROOT/demo-app"

echo "▶ [2/6] Loading demo-app into kind..."
kind load docker-image sre-gym/demo-app:dev --name "$CLUSTER"

# ── 2. Build agent-gateway ─────────────────────────────────
echo ""
echo "▶ [3/6] Building agent-gateway Docker image..."
docker build \
  -t sre-gym/agent-gateway:dev \
  -f "$REPO_ROOT/services/agent-gateway/Dockerfile" \
  "$REPO_ROOT"

echo "▶ [4/6] Loading agent-gateway into kind..."
kind load docker-image sre-gym/agent-gateway:dev --name "$CLUSTER"

# ── 3. Apply K8s manifests ─────────────────────────────────
echo ""
echo "▶ [5/6] Applying demo-app manifests..."
kubectl apply -f "$REPO_ROOT/deploy/dev/demo-app.yaml"

echo "▶ [6/6] Applying agent-gateway manifests..."
kubectl apply -f "$REPO_ROOT/deploy/dev/agent-gateway-dev.yaml"

# ── 4. Wait for rollout ───────────────────────────────────
echo ""
echo "⏳ Waiting for demo-app rollout..."
kubectl rollout status deployment/demo-app -n drill-demo --timeout=120s

echo "⏳ Waiting for agent-gateway rollout..."
kubectl rollout status deployment/agent-gateway -n sre-gym-system --timeout=120s

# ── 5. Status check ───────────────────────────────────────
echo ""
echo "============================================"
echo " ✅  Deploy complete! Pod status:"
echo "============================================"
echo ""
echo "── drill-demo ──"
kubectl get pods -n drill-demo -o wide
echo ""
echo "── sre-gym-system ──"
kubectl get pods -n sre-gym-system -o wide
echo ""

# Port-forward hints
echo "============================================"
echo " 🔗  Access:"
echo "   agent-gateway API:  kubectl port-forward -n sre-gym-system svc/agent-gateway 8000:8000"
echo "   demo-app:           kubectl port-forward -n drill-demo svc/demo-app 8080:80"
echo "   Frontend (vite):    cd web && npm run dev  (proxies /api → localhost:8000)"
echo ""
echo "   Then open: http://localhost:3000"
echo "============================================"
