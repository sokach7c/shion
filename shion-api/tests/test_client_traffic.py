"""Client interface-traffic accounting: day formats and count modes."""

from unittest import TestCase

from pydantic import ValidationError

from app.common.errors import Invalid
from app.schemas.clients import ClientCreate
from app.services.plans.ledger import cycle_usage, verified_days


class DayFormatTests(TestCase):
    def test_accepts_only_directional_interface_days(self):
        days = {"20000": {"rx": "10", "tx": "30"}}
        self.assertIs(verified_days(days), days)
        for row in (
            {"bytes": "1"},
            {"rx": "1", "tx": "2", "legacy": "3"},
            {"rx": "1"},
            {"rx": "1", "tx": "1", "bytes": "1"},
            {"rx": "-1", "tx": "0"},
            {"rx": 1, "tx": "0"},
        ):
            with self.subTest(row=row), self.assertRaises(Invalid):
                verified_days({"20000": row})

    def test_count_modes(self):
        days = {
            "19999": {"rx": "1000", "tx": "1000"},  # before the cycle
            "20000": {"rx": "10", "tx": "30"},
            "20001": {"rx": "50", "tx": "0"},
        }
        self.assertEqual(cycle_usage(days, 20000, 20002, "two_way"), 90)
        self.assertEqual(cycle_usage(days, 20000, 20002, "one_way"), 60)


class ClientTrafficConfigTests(TestCase):
    def test_count_mode_and_threshold_above_limit(self):
        base = {"name": "edge", "traffic_limit_bytes": 1024, "traffic_block_percent": 150}
        self.assertEqual(ClientCreate.model_validate(base).traffic_count_mode, "two_way")
        self.assertEqual(
            ClientCreate.model_validate({**base, "traffic_count_mode": "one_way"}).traffic_count_mode, "one_way"
        )
        with self.assertRaises(ValidationError):
            ClientCreate.model_validate({**base, "traffic_count_mode": "both"})
