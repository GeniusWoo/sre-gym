.PHONY: proto-gen build test lint docker-build clean

GO_SERVICES := chaos-runner load-runner drill-orchestrator env-manager provisioner collector
PY_SERVICES := agent-gateway analyzer java-analyzer

# Proto generation
proto-gen:
	@echo "Generating proto code..."
	@bash scripts/proto-gen.sh

# Build all Go services
build: $(addprefix build-,$(GO_SERVICES))

build-%:
	@echo "Building $*..."
	cd services/$* && go build -o ../../bin/$* ./cmd/$*/

# Test all Go services
test:
	@for svc in $(GO_SERVICES); do \
		echo "Testing $$svc..."; \
		cd services/$$svc && go test ./... -v && cd ../..; \
	done

test-%:
	cd services/$* && go test ./... -v

# Lint
lint:
	@for svc in $(GO_SERVICES); do \
		echo "Linting $$svc..."; \
		cd services/$$svc && golangci-lint run ./... && cd ../..; \
	done

# Docker build
docker-build: $(addprefix docker-build-,$(GO_SERVICES))

docker-build-%:
	docker build -t sre-gym/$*:latest -f services/$*/Dockerfile .

# Clean
clean:
	rm -rf bin/
