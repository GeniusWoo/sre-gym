#!/usr/bin/env bash
# SRE Gym - WSL development environment setup (from scratch)
# Installs: Go, Docker, kubectl, kind, Helm, protoc, PostgreSQL, and creates a kind cluster with Chaos Mesh
set -euo pipefail

export PATH="$PATH:/usr/local/go/bin:$HOME/go/bin"
export GOPATH="$HOME/go"

echo "==============================="
echo " SRE Gym WSL Environment Setup"
echo "==============================="

# ── 1. Base packages ──
echo ""
echo "[1/9] Installing base packages..."
sudo apt-get update -qq
sudo apt-get install -y -qq ca-certificates curl gnupg lsb-release apt-transport-https \
  make gcc git unzip jq postgresql-client 2>&1 | tail -3
echo "  ✓ Base packages"

# ── 2. Go ──
echo ""
echo "[2/9] Installing Go 1.23.4..."
if ! command -v go &>/dev/null; then
  curl -fsSL https://go.dev/dl/go1.23.4.linux-amd64.tar.gz -o /tmp/go.tar.gz
  sudo rm -rf /usr/local/go
  sudo tar -C /usr/local -xzf /tmp/go.tar.gz
  rm /tmp/go.tar.gz
  grep -q '/usr/local/go/bin' ~/.bashrc || echo 'export PATH=$PATH:/usr/local/go/bin:$HOME/go/bin' >> ~/.bashrc
fi
go version
echo "  ✓ Go"

# ── 3. Docker Engine ──
echo ""
echo "[3/9] Installing Docker Engine..."
if ! command -v docker &>/dev/null; then
  for pkg in docker.io docker-doc docker-compose podman-docker containerd runc; do
    sudo apt-get remove -y "$pkg" 2>/dev/null || true
  done
  sudo install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo gpg --dearmor -o /etc/apt/keyrings/docker.gpg --yes
  sudo chmod a+r /etc/apt/keyrings/docker.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" \
    | sudo tee /etc/apt/sources.list.d/docker.list > /dev/null
  sudo apt-get update -qq
  sudo apt-get install -y -qq docker-ce docker-ce-cli containerd.io docker-buildx-plugin 2>&1 | tail -3
  sudo systemctl enable docker
  sudo systemctl start docker
  sudo usermod -aG docker "$USER"
fi
sudo docker version --format '{{.Server.Version}}' 2>/dev/null && echo "  ✓ Docker" || echo "  ⚠ Docker installed but needs restart for group permissions"

# ── 4. kubectl ──
echo ""
echo "[4/9] Installing kubectl..."
if ! command -v kubectl &>/dev/null; then
  KUBECTL_VER=$(curl -fsSL https://dl.k8s.io/release/stable.txt)
  curl -fsSL "https://dl.k8s.io/release/${KUBECTL_VER}/bin/linux/amd64/kubectl" -o /tmp/kubectl
  sudo install -o root -g root -m 0755 /tmp/kubectl /usr/local/bin/kubectl
  rm /tmp/kubectl
fi
kubectl version --client --short 2>/dev/null || kubectl version --client 2>/dev/null | head -1
echo "  ✓ kubectl"

# ── 5. kind ──
echo ""
echo "[5/9] Installing kind..."
if ! command -v kind &>/dev/null; then
  KIND_VER="v0.25.0"
  curl -fsSL "https://kind.sigs.k8s.io/dl/${KIND_VER}/kind-linux-amd64" -o /tmp/kind
  sudo install -o root -g root -m 0755 /tmp/kind /usr/local/bin/kind
  rm /tmp/kind
fi
kind version
echo "  ✓ kind"

# ── 6. Helm ──
echo ""
echo "[6/9] Installing Helm..."
if ! command -v helm &>/dev/null; then
  curl -fsSL https://raw.githubusercontent.com/helm/helm/main/scripts/get-helm-3 | bash
fi
helm version --short
echo "  ✓ Helm"

# ── 7. protoc + Go/Python plugins ──
echo ""
echo "[7/9] Installing protoc and plugins..."
if ! command -v protoc &>/dev/null; then
  PROTOC_VER="28.3"
  curl -fsSL "https://github.com/protocolbuffers/protobuf/releases/download/v${PROTOC_VER}/protoc-${PROTOC_VER}-linux-x86_64.zip" -o /tmp/protoc.zip
  sudo unzip -o /tmp/protoc.zip -d /usr/local bin/protoc 'include/*' 2>/dev/null
  rm /tmp/protoc.zip
fi
protoc --version

# Go proto plugins
go install google.golang.org/protobuf/cmd/protoc-gen-go@latest
go install google.golang.org/grpc/cmd/protoc-gen-go-grpc@latest
echo "  ✓ protoc + protoc-gen-go + protoc-gen-go-grpc"

# ── 8. Create kind cluster ──
echo ""
echo "[8/9] Creating kind cluster 'sre-gym'..."
if ! sudo kind get clusters 2>/dev/null | grep -q sre-gym; then
  cat <<'KINDCFG' > /tmp/kind-config.yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
name: sre-gym
nodes:
  - role: control-plane
  - role: worker
  - role: worker
KINDCFG
  sudo kind create cluster --config /tmp/kind-config.yaml --wait 120s
  rm /tmp/kind-config.yaml
fi
# Copy kubeconfig for current user
mkdir -p ~/.kube
sudo kind get kubeconfig --name sre-gym > ~/.kube/config 2>/dev/null || sudo cp /root/.kube/config ~/.kube/config 2>/dev/null || true
chmod 600 ~/.kube/config 2>/dev/null || true
kubectl cluster-info 2>/dev/null | head -2
echo "  ✓ kind cluster 'sre-gym'"

# ── 9. Install Chaos Mesh ──
echo ""
echo "[9/9] Installing Chaos Mesh..."
helm repo add chaos-mesh https://charts.chaos-mesh.org 2>/dev/null || true
helm repo update 2>/dev/null

if ! kubectl get namespace chaos-mesh &>/dev/null; then
  kubectl create namespace chaos-mesh
fi

if ! helm list -n chaos-mesh 2>/dev/null | grep -q chaos-mesh; then
  helm install chaos-mesh chaos-mesh/chaos-mesh \
    -n chaos-mesh \
    --set chaosDaemon.runtime=containerd \
    --set chaosDaemon.socketPath=/run/containerd/containerd.sock \
    --version 2.7.0 \
    --wait --timeout 300s
fi
echo "  ✓ Chaos Mesh"

# ── Create platform namespaces ──
echo ""
echo "[Extra] Creating platform namespaces..."
kubectl apply -f - <<'NS'
apiVersion: v1
kind: Namespace
metadata:
  name: sre-gym-system
  labels:
    managed-by: sre-gym
---
apiVersion: v1
kind: Namespace
metadata:
  name: sre-gym-engine
  labels:
    managed-by: sre-gym
NS
echo "  ✓ Namespaces created"

# ── Install PostgreSQL in K8s ──
echo ""
echo "[Extra] Deploying PostgreSQL..."
if ! kubectl get deployment postgres -n sre-gym-system &>/dev/null; then
  kubectl apply -n sre-gym-system -f - <<'PGDEPLOY'
apiVersion: v1
kind: Secret
metadata:
  name: chaos-runner-db
  namespace: sre-gym-system
type: Opaque
stringData:
  dsn: "postgres://sregym:sregym123@postgres:5432/chaosrunner?sslmode=disable"
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: postgres-init
  namespace: sre-gym-system
data:
  init.sql: |
    CREATE DATABASE chaosrunner;
    \c chaosrunner
    CREATE TABLE IF NOT EXISTS chaos_experiments (
        id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        drill_id         VARCHAR(64)  NOT NULL,
        target_namespace VARCHAR(128) NOT NULL,
        fault_type       VARCHAR(32)  NOT NULL,
        cr_kind          VARCHAR(32)  NOT NULL,
        cr_name          VARCHAR(128) NOT NULL,
        selector         JSONB        NOT NULL,
        fault_params     JSONB        NOT NULL,
        phase            VARCHAR(16)  NOT NULL,
        affected_pods    INTEGER      DEFAULT 0,
        duration_seconds INTEGER      NOT NULL,
        requested_by     VARCHAR(128),
        started_at       TIMESTAMPTZ  DEFAULT now(),
        ends_at          TIMESTAMPTZ,
        recovered_at     TIMESTAMPTZ,
        reject_reason    TEXT,
        created_at       TIMESTAMPTZ  DEFAULT now()
    );
    CREATE INDEX idx_chaos_drill    ON chaos_experiments(drill_id);
    CREATE INDEX idx_chaos_ns_phase ON chaos_experiments(target_namespace, phase);
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: postgres
  namespace: sre-gym-system
spec:
  replicas: 1
  selector:
    matchLabels:
      app: postgres
  template:
    metadata:
      labels:
        app: postgres
    spec:
      containers:
        - name: postgres
          image: postgres:16-alpine
          ports:
            - containerPort: 5432
          env:
            - name: POSTGRES_USER
              value: sregym
            - name: POSTGRES_PASSWORD
              value: sregym123
            - name: POSTGRES_DB
              value: chaosrunner
          volumeMounts:
            - name: init-scripts
              mountPath: /docker-entrypoint-initdb.d
      volumes:
        - name: init-scripts
          configMap:
            name: postgres-init
---
apiVersion: v1
kind: Service
metadata:
  name: postgres
  namespace: sre-gym-system
spec:
  selector:
    app: postgres
  ports:
    - port: 5432
      targetPort: 5432
PGDEPLOY
fi
echo "  ✓ PostgreSQL deployed"

echo ""
echo "==============================="
echo " Setup complete!"
echo "==============================="
echo ""
echo "Summary:"
echo "  Go:          $(go version 2>/dev/null)"
echo "  Docker:      $(sudo docker version --format '{{.Server.Version}}' 2>/dev/null || echo 'installed')"
echo "  kubectl:     $(kubectl version --client -o json 2>/dev/null | jq -r '.clientVersion.gitVersion' 2>/dev/null || echo 'installed')"
echo "  kind:        $(kind version 2>/dev/null)"
echo "  Helm:        $(helm version --short 2>/dev/null)"
echo "  protoc:      $(protoc --version 2>/dev/null)"
echo "  Cluster:     sre-gym (kind)"
echo "  Chaos Mesh:  installed in chaos-mesh namespace"
echo "  PostgreSQL:  deployed in sre-gym-system namespace"
echo ""
echo "Next: cd to sre-gym and run 'go mod tidy && go build ./...' for each service"
