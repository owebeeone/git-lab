"""Mutable user settings backed by the active service config file."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from griplab_service.config import ServiceConfig, normalize_file_ignore_patterns


@dataclass
class FileIgnoreSettings:
    enabled: bool
    patterns: list[str]

    def to_json(self) -> dict[str, object]:
        return {
            "enabled": self.enabled,
            "patterns": list(self.patterns),
        }


class SettingsStore:
    def __init__(self, config: ServiceConfig) -> None:
        self.config_path = config.path
        self.file_ignore = FileIgnoreSettings(
            enabled=config.file_ignore.enabled,
            patterns=list(config.file_ignore.patterns),
        )

    def payload(self) -> dict[str, object]:
        return {"fileIgnore": self.file_ignore.to_json()}

    def update(self, payload: dict[str, Any]) -> dict[str, object]:
        if "fileIgnore" in payload:
            value = payload.get("fileIgnore")
            if not isinstance(value, dict):
                raise ValueError("fileIgnore must be an object")
            self._update_file_ignore(value)
        self._persist()
        return self.payload()

    def _update_file_ignore(self, value: dict[str, Any]) -> None:
        enabled = bool(value.get("enabled", self.file_ignore.enabled))
        raw_patterns = value.get("patterns", self.file_ignore.patterns)
        if not isinstance(raw_patterns, list):
            raise ValueError("fileIgnore.patterns must be a list")
        self.file_ignore = FileIgnoreSettings(
            enabled=enabled,
            patterns=normalize_file_ignore_patterns(raw_patterns),
        )

    def _persist(self) -> None:
        if self.config_path is None:
            return
        config = read_config_json(self.config_path)
        config["fileIgnore"] = self.file_ignore.to_json()
        write_config_json(self.config_path, config)


def read_config_json(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as f:
        value = json.load(f)
    if not isinstance(value, dict):
        raise ValueError("config root must be an object")
    return value


def write_config_json(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.tmp")
    temp.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.chmod(temp, 0o600)
    os.replace(temp, path)
