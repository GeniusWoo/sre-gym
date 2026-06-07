"""Drill management endpoints."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..models import Drill
from .. import store

router = APIRouter(prefix="/api/v1/drills", tags=["drills"])


@router.get("", response_model=list[Drill])
async def list_drills():
    return list(store.DRILLS.values())


@router.get("/{drill_id}", response_model=Drill)
async def get_drill(drill_id: str):
    if drill_id not in store.DRILLS:
        raise HTTPException(404, f"Drill {drill_id} not found")
    return store.DRILLS[drill_id]
