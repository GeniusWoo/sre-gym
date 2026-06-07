"""LLM model configuration endpoints."""

from __future__ import annotations

import uuid
import logging
from fastapi import APIRouter, HTTPException

from ..models import ModelConfig
from .. import store

logger = logging.getLogger("agent-gateway.routes.models")
router = APIRouter(prefix="/api/v1/models", tags=["models"])


@router.get("", response_model=list[ModelConfig])
async def list_models():
    return list(store.MODELS.values())


@router.post("", response_model=ModelConfig)
async def create_model(cfg: ModelConfig):
    if not cfg.id:
        cfg.id = f"model-{uuid.uuid4().hex[:6]}"
    store.MODELS[cfg.id] = cfg
    logger.info("Created model config: %s", cfg.id)
    return cfg


@router.patch("/{model_id}", response_model=ModelConfig)
async def update_model(model_id: str, patch: dict):
    if model_id not in store.MODELS:
        raise HTTPException(404, f"Model {model_id} not found")
    model = store.MODELS[model_id]
    data = model.model_dump()
    data.update({k: v for k, v in patch.items() if v is not None})
    store.MODELS[model_id] = ModelConfig(**data)
    return store.MODELS[model_id]
