"""Tool registry endpoints."""

from __future__ import annotations

from fastapi import APIRouter

from ..models import RegisteredTool
from .. import store

router = APIRouter(prefix="/api/v1/tools", tags=["tools"])


@router.get("", response_model=list[RegisteredTool])
async def list_tools():
    return store.TOOLS
