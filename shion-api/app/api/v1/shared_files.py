"""Administrative shared files and safe public text delivery."""

from fastapi import APIRouter, BackgroundTasks, Depends, Request, Response

from app.api.audit import bounded_audited_route
from app.api.response import ok
from app.api.v1.deps import DatabaseDep, SecurityDep, require_admin
from app.common.errors import ServiceError
from app.schemas import shared_files as dto
from app.schemas.ids import ID
from app.schemas.response import ApiResponse
from app.services.identity.security import PUBLIC_HEADERS
from app.services.subscription import shared_files as service

router = APIRouter(
    prefix="/shared-files",
    tags=["shared-files"],
    route_class=bounded_audited_route(),
    dependencies=[Depends(require_admin)],
)
public_router = APIRouter(include_in_schema=False)


@router.get("", response_model=ApiResponse[list[dto.SharedFileSummary]])
async def list_files(database: DatabaseDep):
    return ok(await service.list_files(database))


@router.post("", status_code=201, response_model=ApiResponse[dto.SharedFileDetail])
async def create_file(payload: dto.SharedFileCreate, database: DatabaseDep):
    return ok(await service.create_file(database, payload))


@router.patch("/directory", response_model=ApiResponse[dto.SharedDirectoryResult])
async def set_directory_visibility(payload: dto.SharedDirectoryVisibility, database: DatabaseDep):
    return ok(await service.set_directory_visibility(database, payload.prefix, payload.enabled))


@router.get("/{file_id}", response_model=ApiResponse[dto.SharedFileDetail])
async def get_file(file_id: ID, database: DatabaseDep):
    return ok(await service.get_file(database, file_id))


@router.patch("/{file_id}", response_model=ApiResponse[dto.SharedFileDetail])
async def update_file(file_id: ID, payload: dto.SharedFileUpdate, database: DatabaseDep):
    return ok(await service.update_file(database, file_id, payload))


@router.delete("/{file_id}", response_model=ApiResponse[None])
async def delete_file(file_id: ID, database: DatabaseDep):
    await service.delete_file(database, file_id)
    return ok(None)


@public_router.api_route("/f/{file_path:path}", methods=["GET", "HEAD"], include_in_schema=False)
async def read_file(
    request: Request,
    background: BackgroundTasks,
    file_path: str,
    database: DatabaseDep,
    security: SecurityDep,
    download: bool = False,
) -> Response:
    try:
        key = file_path.strip().strip("/").lower()
        security.external(request.client.host if request.client else "unknown", "shared_file", key)
        delivery = await service.public_delivery(
            database, file_path, request.headers.get("if-none-match", ""), head=request.method == "HEAD"
        )
        headers = {**PUBLIC_HEADERS, "ETag": delivery.etag}
        if delivery.not_modified:
            return Response(status_code=304, headers=headers)
        if delivery.access_id:
            background.add_task(service.record_access, database, delivery.access_id)
        if download:
            # Validated path segments contain only ASCII letters, digits, dot, underscore and hyphen.
            headers["Content-Disposition"] = f'attachment; filename="{delivery.path.rsplit("/", 1)[-1]}"'
        headers["Content-Length"] = str(delivery.size_bytes)
        media = "application/json" if delivery.path.lower().endswith(".json") else "text/plain"
        return Response(delivery.content, media_type=media + "; charset=utf-8", headers=headers)
    except ServiceError as error:
        error.headers = {**(error.headers or {}), **PUBLIC_HEADERS}
        raise
