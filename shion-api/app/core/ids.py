"""63 位雪花 ID：41 位毫秒、10 位节点、12 位序列。"""

import os
import threading
import time
from pathlib import Path

EPOCH_MS = 1735689600000  # 2025-01-01T00:00:00Z，发布后不可修改。
MAX_TIME = (1 << 41) - 1
MAX_ID = (1 << 63) - 1
MAX_DRIFT_MS = 35_000


class Snowflake:
    def __init__(self, worker_id: int):
        if type(worker_id) is not int or not 0 <= worker_id <= 1023:
            raise ValueError("雪花节点号必须为 0–1023")
        self.worker_id = worker_id
        self.pid = os.getpid()
        self.mutex = threading.Lock()
        self.closed = False
        self.last_ms = time.time_ns() // 1_000_000
        self.sequence = -1
        self._validate(self.last_ms, self.last_ms)

    @staticmethod
    def _validate(stamp: int, now: int):
        if not 0 < stamp - EPOCH_MS <= MAX_TIME:
            raise RuntimeError("雪花 ID 时间超出支持范围")
        if stamp - now > MAX_DRIFT_MS:
            raise RuntimeError("系统时钟回拨过大，请校准时钟后重试")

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
            self.last_ms, self.sequence = stamp, sequence
            return str(((stamp - EPOCH_MS) << 22) | (self.worker_id << 12) | sequence)

    def close(self):
        with self.mutex:
            self.closed = True


_generator: Snowflake | None = None


def start_ids(worker_id: int, data_dir: Path | None = None):
    global _generator
    if _generator is not None:
        raise RuntimeError("雪花 ID 生成器已启动")
    _generator = Snowflake(worker_id)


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
