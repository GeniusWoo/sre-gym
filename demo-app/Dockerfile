FROM golang:1.23-alpine AS builder
ARG GOPROXY=https://goproxy.cn,direct
ENV GOPROXY=${GOPROXY}
WORKDIR /app
COPY go.mod .
COPY main.go .
RUN CGO_ENABLED=0 go build -o /demo-app .

FROM alpine:3.19
COPY --from=builder /demo-app /demo-app
EXPOSE 8080
ENTRYPOINT ["/demo-app"]
