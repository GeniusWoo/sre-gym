FROM golang:1.23-alpine AS builder
WORKDIR /app
COPY pkg/ pkg/
COPY services/provisioner/ services/provisioner/
COPY go.work go.work
WORKDIR /app/services/provisioner
RUN go mod download
RUN CGO_ENABLED=0 go build -o /provisioner ./cmd/provisioner/

FROM alpine:3.20
RUN apk add --no-cache ca-certificates
COPY --from=builder /provisioner /usr/local/bin/provisioner
EXPOSE 9090 9091
ENTRYPOINT ["provisioner"]
