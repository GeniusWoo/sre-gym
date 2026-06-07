FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY pkg/ pkg/
COPY services/env-manager/ services/env-manager/
COPY go.work go.work
WORKDIR /app/services/env-manager
RUN go mod download
RUN CGO_ENABLED=0 go build -o /env-manager ./cmd/env-manager/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /env-manager /usr/local/bin/env-manager
EXPOSE 9090 9091
ENTRYPOINT ["env-manager"]
