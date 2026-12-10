from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends

import app.services.xray.external_nodes as _nodes_service
from app.api.audit import bounded_audited_route
from app.api.response import ok
from app.api.v1.deps import ClashStateDep, ExternalNodeStateDep, require_admin
from app.parsers import parse_subscription
from app.schemas.clash import ParsePayload, ParseResult, SourceImportPayload, SourceImportResult
from app.schemas.external_nodes import DeleteNodes, EditNode, ExternalNodeRecord, ImportedNodes, ImportNodes
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.services.clash import editor_api

router = APIRouter(
    route_class=bounded_audited_route(),
    prefix="/external-nodes",
    tags=["external-nodes"],
    dependencies=[Depends(require_admin)],
)


@router.get("", response_model=ApiResponse[list[ExternalNodeRecord]])
async def list_nodes(nodes: ExternalNodeStateDep):
    return ok(await _nodes_service.list_items(nodes))


@router.post("/import", status_code=201, response_model=ApiResponse[ImportedNodes])
async def import_nodes(payload: ImportNodes, nodes: ExternalNodeStateDep):
    ids = await _nodes_service.import_nodes(nodes, payload)
    return ok({"ids": ids, "imported": len(ids)})


@router.patch("/{node_id}", response_model=ApiResponse[ExternalNodeRecord])
async def edit(node_id: ID, payload: EditNode, nodes: ExternalNodeStateDep):
    return ok(await _nodes_service.edit(nodes, node_id, payload))


@router.delete("", response_model=ApiResponse[None])
async def delete_nodes(payload: DeleteNodes, nodes: ExternalNodeStateDep):
    await _nodes_service.remove(nodes, payload.ids)
    return ok(None)


@router.post("/parse", response_model=ApiResponse[ParseResult])
async def parse(payload: ParsePayload):
    return ok(await asyncio.to_thread(parse_subscription, payload.content))


@router.post("/source-import", response_model=ApiResponse[SourceImportResult])
async def source_import(payload: SourceImportPayload, clash: ClashStateDep):
    return ok(await editor_api.import_source_result(clash, payload))
