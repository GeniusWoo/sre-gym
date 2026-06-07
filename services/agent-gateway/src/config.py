"""Application configuration via environment variables."""

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    # Server
    host: str = "0.0.0.0"
    port: int = 8000
    debug: bool = False

    # K8s — auto-detected when running in-cluster; set KUBECONFIG for local dev
    kubeconfig: str = ""  # empty = auto (in-cluster or ~/.kube/config)

    # chaos-runner gRPC
    chaos_runner_addr: str = "chaos-runner.sre-gym-system:9090"

    # Redis (optional, for future caching/rate-limiting)
    redis_url: str = ""

    model_config = {"env_prefix": "GATEWAY_"}


settings = Settings()
