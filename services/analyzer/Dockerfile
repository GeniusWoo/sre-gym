FROM python:3.11-slim
WORKDIR /app
COPY services/analyzer/pyproject.toml .
RUN pip install --no-cache-dir .
COPY services/analyzer/src/ src/
CMD ["python", "-m", "src.main"]
