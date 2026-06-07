FROM golang:1.23-alpine AS builder
ARG GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=${GOPROXY}
ENV GOWORK=off
WORKDIR /app
COPY pkg/ pkg/
COPY services/chaos-runner/ services/chaos-runner/
WORKDIR /app/services/chaos-runner
RUN go mod download
RUN CGO_ENABLED=0 go build -o /chaos-runner ./cmd/chaos-runner/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /chaos-runner /usr/local/bin/chaos-runner
EXPOSE 9090 9091
ENTRYPOINT ["chaos-runner"]
