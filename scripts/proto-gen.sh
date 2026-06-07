#!/usr/bin/env bash
set -euo pipefail

PROTO_DIR="proto"
OUT_DIR="gen"

mkdir -p "$OUT_DIR/go" "$OUT_DIR/python"

# Go generation
protoc \
  --proto_path="$PROTO_DIR" \
  --go_out="$OUT_DIR/go" --go_opt=paths=source_relative \
  --go-grpc_out="$OUT_DIR/go" --go-grpc_opt=paths=source_relative \
  $(find "$PROTO_DIR" -name "*.proto")

# Python generation
python -m grpc_tools.protoc \
  --proto_path="$PROTO_DIR" \
  --python_out="$OUT_DIR/python" \
  --grpc_python_out="$OUT_DIR/python" \
  $(find "$PROTO_DIR" -name "*.proto")

echo "Proto generation complete."
