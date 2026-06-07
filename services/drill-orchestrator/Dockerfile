FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY pkg/ pkg/
COPY services/drill-orchestrator/ services/drill-orchestrator/
COPY go.work go.work
WORKDIR /app/services/drill-orchestrator
RUN go mod download
RUN CGO_ENABLED=0 go build -o /drill-orchestrator ./cmd/drill-orchestrator/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /drill-orchestrator /usr/local/bin/drill-orchestrator
EXPOSE 9090 9091
ENTRYPOINT ["drill-orchestrator"]
