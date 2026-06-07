FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY pkg/ pkg/
COPY services/collector/ services/collector/
COPY go.work go.work
WORKDIR /app/services/collector
RUN go mod download
RUN CGO_ENABLED=0 go build -o /collector ./cmd/collector/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /collector /usr/local/bin/collector
EXPOSE 9090 9091
ENTRYPOINT ["collector"]
