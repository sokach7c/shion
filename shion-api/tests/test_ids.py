"""Snowflake ID generator."""

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from app.core import ids


class SnowflakeTests(TestCase):
    def test_reservation_covers_five_seconds_and_restart_remains_monotonic(self):
        now = ids.EPOCH_MS + 100_000
        with (
            TemporaryDirectory(dir=Path.cwd()) as directory,
            patch.object(ids.time, "time_ns", return_value=now * 1_000_000) as clock,
        ):
            first = ids.Snowflake(1, Path(directory))
            try:
                with patch.object(ids.os, "fsync", wraps=ids.os.fsync) as fsync:
                    previous = first.next()
                    for milliseconds in (1000, 2000, 4999):
                        clock.return_value = (now + milliseconds) * 1_000_000
                        current = first.next()
                        self.assertGreater(int(current), int(previous))
                        previous = current
                    self.assertEqual(fsync.call_count, 2)  # file + directory, once per reservation
                self.assertEqual(first.reserved_until, now + ids.LEASE_MS)
            finally:
                first.close()
            second = ids.Snowflake(1, Path(directory))
            try:
                self.assertGreater(int(second.next()), int(previous))
            finally:
                second.close()

    def test_many_graceful_restarts_and_real_clock_rollback(self):
        now = ids.EPOCH_MS + 100_000
        with (
            TemporaryDirectory() as directory,
            patch.object(ids.time, "time_ns", return_value=now * 1_000_000) as clock,
        ):
            previous = 0
            for _ in range(30):
                generator = ids.Snowflake(2, Path(directory))
                for _ in range(10):
                    current = int(generator.next())
                    self.assertGreater(current, previous)
                    previous = current
                generator.close()
                generator.close()  # Idempotence must not rewrite another worker's state.
            clock.return_value = (now - ids.MAX_DRIFT_MS - 1) * 1_000_000
            with self.assertRaisesRegex(RuntimeError, "时钟回拨"):
                ids.Snowflake(2, Path(directory))

    def test_crash_reservation_is_still_skipped(self):
        now = ids.EPOCH_MS + 100_000
        with TemporaryDirectory() as directory, patch.object(ids.time, "time_ns", return_value=now * 1_000_000):
            first = ids.Snowflake(3, Path(directory))
            previous = first.next()
            reserved = first.reserved_until
            first.file_lock.release()  # Simulate exit without close/lease contraction.
            second = ids.Snowflake(3, Path(directory))
            try:
                self.assertGreater(second.last_ms, reserved)
                self.assertGreater(int(second.next()), int(previous))
            finally:
                second.close()
