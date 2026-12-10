"""Print the API OpenAPI document without config, database or frontend; used to generate UI types."""

import json
import sys
from unittest.mock import patch

from app import main
from app.schemas.config import AppConfig


def build() -> dict:
    config = AppConfig.model_validate({"auth": {"secret_key": "openapi-export-only-" * 4}})
    with patch.object(main, "setup_logger"), patch.object(main, "configure"), patch.object(main, "mount_frontend"):
        return main.create_app(config).openapi()


if __name__ == "__main__":
    json.dump(build(), sys.stdout, ensure_ascii=False, indent=2, sort_keys=True)
    sys.stdout.write("\n")
