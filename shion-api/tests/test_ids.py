"""Snowflake ID generator."""

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from app.core import ids


class SnowflakeTests(TestCase):
    def setUp(self):
        self.now = ids.EPOCH_MS + 100_000
        self.clock = self.enterContext(patch.object(ids.time, "time_ns", return_value=self.now * 1_000_000))

    def test_sequence_overflow_and_worker_bits(self):
        generator = ids.Snowflake(1023)
        first = ((self.now - ids.EPOCH_MS) << 22) | (1023 << 12)
        self.assertEqual([int(generator.next()) for _ in range(4096)], list(range(first, first + 4096)))
        self.assertEqual(int(generator.next()), first + (1 << 22))
        self.clock.return_value = (ids.EPOCH_MS + ids.MAX_TIME) * 1_000_000
        for _ in range(4095):
            generator.next()
        self.assertEqual(int(generator.next()), ids.MAX_ID)
        with self.assertRaisesRegex(RuntimeError, "时间超出"):
            generator.next()

    def test_rollback_limit_and_process_guard(self):
        generator = ids.Snowflake(0)
        previous = int(generator.next())
        self.clock.return_value = (self.now - ids.MAX_DRIFT_MS) * 1_000_000
        self.assertEqual(int(generator.next()), previous + 1)
        self.clock.return_value -= 1_000_000
        with self.assertRaisesRegex(RuntimeError, "时钟回拨"):
            generator.next()
        self.clock.return_value = self.now * 1_000_000
        self.assertEqual(int(generator.next()), previous + 2)
        with (
            patch.object(ids.os, "getpid", return_value=generator.pid + 1),
            self.assertRaisesRegex(RuntimeError, "跨进程"),
        ):
            generator.next()
        generator.close()
        with self.assertRaisesRegex(RuntimeError, "已关闭"):
            generator.next()

    def test_concurrent_generation(self):
        generator = ids.Snowflake(1)
        with ThreadPoolExecutor(max_workers=8) as pool:
            values = set(pool.map(lambda _: generator.next(), range(5000)))
        self.assertEqual(len(values), 5000)

    def test_lifecycle_ignores_legacy_files_and_needs_no_directory(self):
        with TemporaryDirectory() as directory, patch.object(ids, "_generator", None):
            root = Path(directory)
            lease = root / "1.json"
            lease.write_text("legacy")
            for worker in (-1, 1024, True):
                with self.assertRaises(ValueError):
                    ids.start_ids(worker)
            ids.start_ids(1, root)
            self.assertTrue(ids.is_running())
            self.assertTrue(ids.new_id().isdigit())
            with self.assertRaises(RuntimeError):
                ids.start_ids(2)
            ids.stop_ids()
            ids.stop_ids()
            self.assertFalse(ids.is_running())
            with self.assertRaises(RuntimeError):
                ids.new_id()
            ids.start_ids(0)
            ids.stop_ids()
            self.assertEqual(list(root.iterdir()), [lease])
            self.assertEqual(lease.read_text(), "legacy")
