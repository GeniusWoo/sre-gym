FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY pkg/ pkg/
COPY services/load-runner/ services/load-runner/
COPY go.work go.work
WORKDIR /app/services/load-runner
RUN go mod download
RUN CGO_ENABLED=0 go build -o /load-runner ./cmd/load-runner/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /load-runner /usr/local/bin/load-runner
EXPOSE 9090 9091
ENTRYPOINT ["load-runner"]
