FROM python:3.11-slim

WORKDIR /app

# Install deps first for layer caching
COPY services/agent-gateway/pyproject.toml .
RUN pip install --no-cache-dir -i https://pypi.tuna.tsinghua.edu.cn/simple . \
    && rm -rf /root/.cache

COPY services/agent-gateway/src/ src/

EXPOSE 8000

CMD ["python", "-m", "src.main"]
