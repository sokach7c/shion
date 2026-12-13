"""Validated repository snapshots and deterministic Agent archives."""

import hashlib
import os
import re
import shutil
import stat
import tempfile
import zipfile
from pathlib import PurePosixPath

from PIL import Image
from pydantic import ValidationError

from app.common.errors import Invalid, NotFound
from app.schemas.fake_sites import SiteManifest


def root(db):
    return db.data_dir / "fake-sites"


def build_path(db, digest):
    if not re.fullmatch(r"[a-f0-9]{64}", digest):
        raise Invalid("文件标识无效")
    return root(db) / "builds" / f"{digest}.zip"


def relative_path(value):
    path = PurePosixPath(value)
    if (
        not value
        or value == "."
        or path.is_absolute()
        or ".." in path.parts
        or "\\" in value
        or ":" in value
        or str(path) != value
    ):
        raise Invalid("仓库路径必须为不含 .. 的相对 POSIX 路径")
    return path


def local_path(directory, value):
    path = directory
    for part in relative_path(value).parts:
        path = path / part
        if path.is_symlink():
            raise Invalid("仓库不能包含符号链接")
    return path


def manifest(directory):
    path = directory / "metadata.json"
    if not path.is_file() or path.stat().st_size > 1024 * 1024:
        raise Invalid("仓库根目录需包含不超过 1 MiB 的 metadata.json")
    try:
        return SiteManifest.model_validate_json(path.read_bytes())
    except ValidationError:
        raise Invalid("metadata.json 格式无效，请检查版本、站点字段及唯一 ID") from None


def cover_file(directory, site):
    if not site.cover:
        raise NotFound("站点未设置封面")
    path = local_path(local_path(directory, site.dir), site.cover)
    if not path.is_file() or path.stat().st_size > 5 * 1024 * 1024:
        raise Invalid("封面必须为不超过 5 MiB 的图片文件")
    try:
        with Image.open(path) as image:
            if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 25_000_000:
                raise Invalid("封面须为 JPEG、PNG 或 WebP，最多 2500 万像素")
            media = {"JPEG": "image/jpeg", "PNG": "image/png", "WEBP": "image/webp"}[image.format]
            image.verify()
    except (OSError, ValueError, Image.DecompressionBombError):
        raise Invalid("封面图片无效") from None
    return path, media


def extract_archive(archive_path, destination):
    destination.mkdir()
    try:
        with zipfile.ZipFile(archive_path) as archive:
            entries = archive.infolist()
            if len(entries) > 20000:
                raise Invalid("ZIP 文件数量超过 20000")
            seen, files, total, written = set(), set(), 0, 0
            for entry in entries:
                name = entry.filename.rstrip("/")
                relative_path(name)
                mode = stat.S_IFMT(entry.external_attr >> 16)
                if entry.flag_bits & 1 or name in seen or mode not in (0, stat.S_IFREG, stat.S_IFDIR):
                    raise Invalid("ZIP 包含加密条目、特殊文件或重复路径")
                seen.add(name)
                total += entry.file_size
                if total > 500 * 1024 * 1024:
                    raise Invalid("ZIP 解压大小超过 500 MiB")
                path = destination / name
                if entry.is_dir():
                    path.mkdir(parents=True, exist_ok=True)
                else:
                    files.add(name)
                    path.parent.mkdir(parents=True, exist_ok=True)
                    with archive.open(entry) as source, path.open("wb") as target:
                        while buf := source.read(1024 * 1024):
                            written += len(buf)
                            if written > 500 * 1024 * 1024:
                                raise Invalid("ZIP 解压大小超过 500 MiB")
                            target.write(buf)
            tops = {name.split("/")[0] for name in files}
            directory = destination
            if len(tops) == 1 and f"{next(iter(tops))}/metadata.json" in files:
                directory = destination / next(iter(tops))
        catalog = manifest(directory)
        for site in catalog.sites:
            folder = local_path(directory, site.dir)
            if not folder.is_dir() or not (folder / "index.html").is_file():
                raise Invalid(f"站点 {site.id} 的目录必须包含 index.html")
            if site.cover:
                cover_file(directory, site)
        return directory, catalog
    except (
        zipfile.BadZipFile,
        RuntimeError,
        NotImplementedError,
        EOFError,
        ValueError,
        FileExistsError,
        NotADirectoryError,
    ):
        raise Invalid("仓库 ZIP 文件无效") from None


def snapshot(db, revision: str):
    if not re.fullmatch(r"[a-f0-9]{64}", revision):
        raise Invalid("仓库版本无效")
    return root(db) / f"repo-{revision}"


def build(db, site, revision):
    directory = local_path(snapshot(db, revision), site.dir)
    paths = sorted((p for p in directory.rglob("*") if p.is_file()), key=lambda p: p.relative_to(directory).as_posix())
    paths = [p for p in paths if p.relative_to(directory).as_posix() != site.cover]
    if len(paths) > 10_000:
        raise Invalid("单个网站部署包不能超过 10,000 个文件")
    if directory / "index.html" not in paths:
        raise Invalid("站点排除封面后必须保留 index.html")
    builds = root(db) / "builds"
    builds.mkdir(parents=True, exist_ok=True, mode=0o700)
    descriptor, temporary = tempfile.mkstemp(dir=builds, prefix=".build-")
    try:
        with os.fdopen(descriptor, "w+b") as stream:
            with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for path in paths:
                    info = zipfile.ZipInfo(path.relative_to(directory).as_posix(), (2020, 1, 1, 0, 0, 0))
                    info.create_system = 3
                    info.external_attr = (stat.S_IFREG | 0o644) << 16
                    info.compress_type = zipfile.ZIP_DEFLATED
                    with path.open("rb") as source, archive.open(info, "w") as target:
                        shutil.copyfileobj(source, target, 1024 * 1024)
                    if stream.tell() > 100 * 1024 * 1024:
                        raise Invalid("网站 ZIP 超过 100 MiB")
            size = stream.tell()
            if size > 100 * 1024 * 1024:
                raise Invalid("网站 ZIP 超过 100 MiB")
            stream.seek(0)
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        os.replace(temporary, build_path(db, digest))
        return {"digest": digest, "size": size}
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)
