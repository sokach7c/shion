"""客户端实用工具目录与受控 Shell 脚本执行接口。"""

from fastapi import APIRouter, Depends, Query

from app.api.audit import AuditedRoute
from app.api.response import ok
from app.api.v1.deps import Admin, ToolsStateDep, require_admin
from app.schemas import tools as dto
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.services.fleet import tools as tools_service

router = APIRouter(
    tags=["tools"],
    dependencies=[Depends(require_admin)],
    route_class=AuditedRoute,
)


@router.get("/tools", response_model=ApiResponse[dto.ToolCatalogResponse])
async def list_tools(tools: ToolsStateDep):
    return ok(tools_service.list_catalog(tools))


@router.get("/clients/{client_id}/tools/{tool_id}/inspect", response_model=ApiResponse[dto.ToolInspectResponse])
async def inspect_client_tool(tools: ToolsStateDep, client_id: ID, tool_id: str):
    return ok(await tools_service.inspect_tool(tools, client_id, tool_id))


@router.post("/clients/{client_id}/tools/{tool_id}/run", response_model=ApiResponse[dto.ToolExecutionView])
async def run_client_tool(
    tools: ToolsStateDep,
    actor: Admin,
    client_id: ID,
    tool_id: str,
    payload: dto.ToolRunRequest,
):
    raw_user = actor.get("user")
    user = raw_user if isinstance(raw_user, dict) else {}
    name = str(user.get("username") or actor.get("username") or actor.get("sub") or "")
    return ok(await tools_service.run_tool(tools, client_id, tool_id, payload, actor=name))


@router.get("/clients/{client_id}/tools/executions", response_model=ApiResponse[dto.ToolExecutionListResponse])
async def list_client_tool_executions(
    tools: ToolsStateDep,
    client_id: ID,
    tool_id: str | None = Query(default=None),
    limit: int = Query(default=20, ge=1, le=50),
):
    return ok(await tools_service.list_executions(tools, client_id, tool_id=tool_id, limit=limit))


@router.get(
    "/clients/{client_id}/tools/executions/{execution_id}",
    response_model=ApiResponse[dto.ToolExecutionView],
)
async def get_client_tool_execution(
    tools: ToolsStateDep,
    client_id: ID,
    execution_id: ID,
    log_offset: int = Query(default=0, ge=0),
):
    return ok(await tools_service.get_execution(tools, client_id, execution_id, log_offset=log_offset))


@router.post(
    "/clients/{client_id}/tools/executions/{execution_id}/cancel",
    response_model=ApiResponse[dto.ToolExecutionView],
)
async def cancel_client_tool_execution(tools: ToolsStateDep, client_id: ID, execution_id: ID):
    return ok(await tools_service.cancel_execution(tools, client_id, execution_id))
