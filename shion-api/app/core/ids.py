"""63 位雪花 ID：41 位毫秒、10 位节点、12 位序列。"""

import json
import os
import threading
import time
from pathlib import Path

from filelock import FileLock

EPOCH_MS = 1735689600000  # 2025-01-01T00:00:00Z，发布后不可修改。
MAX_TIME = (1 << 41) - 1
MAX_ID = (1 << 63) - 1
LEASE_MS = 5_000
# Keep the clock tolerance independent of the short durable reservation.
MAX_DRIFT_MS = 35_000


class Snowflake:
    def __init__(self, worker_id: int, directory: Path):
        if not 0 <= worker_id <= 1023:
            raise ValueError("雪花节点号必须为 0–1023")
        self.worker_id = worker_id
        self.pid = os.getpid()
        self.mutex = threading.Lock()
        self.closed = False
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.path = directory / f"{worker_id}.json"
        self.file_lock = FileLock(str(directory / f"{worker_id}.lock"), timeout=0)
        self.file_lock.acquire()
        try:
            now = time.time_ns() // 1_000_000
            reserved = -1
            if self.path.exists():
                data = json.loads(self.path.read_text())
                if not isinstance(data, dict):
                    raise ValueError("雪花 ID 状态格式无效")
                if data.get("epoch") != EPOCH_MS or data.get("worker") != worker_id:
                    raise ValueError("雪花 ID 状态与配置不一致")
                reserved = data.get("reserved_until")
                if type(reserved) is not int or not EPOCH_MS <= reserved <= EPOCH_MS + MAX_TIME:
                    raise ValueError("雪花 ID 时间预留状态无效")
            self.last_ms = max(now, reserved + 1)
            self.sequence = -1
            self.reserved_until = reserved
            self._validate(self.last_ms, now)
        except BaseException:
            self.file_lock.release()
            raise

    @staticmethod
    def _validate(stamp: int, now: int):
        if not 0 < stamp - EPOCH_MS <= MAX_TIME:
            raise RuntimeError("雪花 ID 时间超出支持范围")
        if stamp - now > MAX_DRIFT_MS:
            raise RuntimeError("系统时钟回拨或雪花时间预留超前，请校准时钟后重试")

    def _reserve(self, stamp: int):
        self._persist(min(stamp + LEASE_MS, EPOCH_MS + MAX_TIME))

    def _persist(self, boundary: int):
        temporary = self.path.with_suffix(".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(descriptor, "w") as file:
            json.dump({"epoch": EPOCH_MS, "worker": self.worker_id, "reserved_until": boundary}, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, self.path)
        if os.name == "posix":
            descriptor = os.open(self.path.parent, os.O_RDONLY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
        self.reserved_until = boundary

    def next(self) -> str:
        with self.mutex:
            if self.closed or self.pid != os.getpid():
                raise RuntimeError("雪花 ID 生成器已关闭或不能跨进程复用")
            now = time.time_ns() // 1_000_000
            stamp = max(now, self.last_ms)
            sequence = self.sequence + 1 if stamp == self.last_ms else 0
            if sequence > 4095:
                stamp += 1
                sequence = 0
            self._validate(stamp, now)
            if stamp > self.reserved_until:
                self._reserve(stamp)
            self.last_ms, self.sequence = stamp, sequence
            return str(((stamp - EPOCH_MS) << 22) | (self.worker_id << 12) | sequence)

    def close(self):
        with self.mutex:
            if self.closed or self.pid != os.getpid():
                return
            try:
                self._persist(self.last_ms)
            finally:
                self.closed = True
                self.file_lock.release()


_generator: Snowflake | None = None


def start_ids(worker_id: int, data_dir: Path):
    global _generator
    if _generator is not None:
        raise RuntimeError("雪花 ID 生成器已启动")
    _generator = Snowflake(worker_id, data_dir)


def stop_ids():
    global _generator
    if _generator is not None:
        _generator.close()
        _generator = None


def new_id() -> str:
    if _generator is None:
        raise RuntimeError("雪花 ID 生成器尚未初始化")
    return _generator.next()


def is_running() -> bool:
    return _generator is not None


def _write_lease_file(path: Path, data: bytes) -> None:
    tmp = path.with_suffix(".tmp")
    descriptor = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def restore_leases(
    data_dir: Path,
    worker_id: int,
    restored_leases: dict[int, bytes],
    *,
    restart: bool = False,
    replace_all: bool = False,
) -> None:
    """Merge restored Snowflake lease files into data_dir while keeping IDs strictly monotonic."""
    was_running = _generator is not None or restart
    if _generator is not None:
        stop_ids()
    try:
        data_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
        if replace_all:
            for existing in data_dir.glob("*.json"):
                if existing.stem.isdigit() and int(existing.stem) <= 1023 and int(existing.stem) not in restored_leases:
                    existing.unlink(missing_ok=True)
        for lease_worker, raw in restored_leases.items():
            target = data_dir / f"{lease_worker}.json"
            if lease_worker != worker_id:
                _write_lease_file(target, raw)
                continue
            parsed = json.loads(raw.decode("utf-8"))
            restored_until = parsed.get("reserved_until")
            if parsed.get("epoch") != EPOCH_MS or parsed.get("worker") != worker_id or type(restored_until) is not int:
                raise ValueError("备份中的雪花 ID 状态无效")
            current_until = -1
            if not replace_all and target.is_file() and not target.is_symlink():
                current = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(current, dict) and type(current.get("reserved_until")) is int:
                    current_until = current["reserved_until"]
            merged = json.dumps(
                {"epoch": EPOCH_MS, "worker": worker_id, "reserved_until": max(current_until, restored_until)}
            ).encode("utf-8")
            _write_lease_file(target, merged)
    finally:
        if was_running and _generator is None:
            start_ids(worker_id, data_dir)
