"""SRE Gym Agent Gateway — BFF for frontend + Agent orchestration hub."""

import logging
from contextlib import asynccontextmanager

import uvicorn
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .config import settings
from .routes import system, k8s, agents, models_route, drills, chaos, tools

logging.basicConfig(
    level=logging.DEBUG if settings.debug else logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
logger = logging.getLogger("agent-gateway")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("agent-gateway starting on %s:%s", settings.host, settings.port)
    # Eagerly initialise K8s client so the first request isn't blocked
    from . import k8s_client
    k8s_client._init()
    yield
    logger.info("agent-gateway shutting down")


app = FastAPI(
    title="SRE Gym Agent Gateway",
    version="0.1.0",
    lifespan=lifespan,
)

# CORS — allow frontend dev server (vite on :3000)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Register route groups
app.include_router(system.router)
app.include_router(k8s.router)
app.include_router(agents.router)
app.include_router(models_route.router)
app.include_router(drills.router)
app.include_router(chaos.router)
app.include_router(tools.router)


@app.get("/healthz")
async def health():
    return {"status": "ok"}


def main():
    uvicorn.run(
        "src.main:app",
        host=settings.host,
        port=settings.port,
        reload=settings.debug,
    )


if __name__ == "__main__":
    main()
