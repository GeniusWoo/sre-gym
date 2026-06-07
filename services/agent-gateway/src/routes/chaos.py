"""Chaos experiment endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from ..models import ChaosExperiment
from .. import store

router = APIRouter(prefix="/api/v1/chaos", tags=["chaos"])


@router.get("/experiments", response_model=list[ChaosExperiment])
async def list_experiments(drill_id: str | None = Query(None)):
    exps = list(store.EXPERIMENTS.values())
    if drill_id:
        exps = [e for e in exps if e.drill_id == drill_id]
    return exps
