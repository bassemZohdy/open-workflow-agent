"""Read evidence that another process has just put in place."""

from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any


def published_json(path: Path, timeout: float = 10.0) -> Any:
    """Return the JSON of a file that exists.

    Windows can refuse to open a file for a moment after another process moved it into place.
    Only that refusal is waited out; a file that is missing or not JSON fails at once.
    """
    deadline = time.monotonic() + timeout
    while True:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except PermissionError:
            if time.monotonic() >= deadline:
                raise
            time.sleep(0.02)
