FROM python:3.11-slim
WORKDIR /app
COPY services/java-analyzer/pyproject.toml .
RUN pip install --no-cache-dir .
COPY services/java-analyzer/src/ src/
CMD ["python", "-m", "src.main"]
