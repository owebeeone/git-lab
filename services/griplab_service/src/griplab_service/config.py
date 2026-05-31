"""Local service configuration."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

DEFAULT_FILE_IGNORE_PATTERNS = (
    ".git",
    ".hg",
    ".svn",
    ".griplab",
    ".grip-lab",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    ".venv",
    "venv",
    "node_modules",
    "dist",
    "build",
    "coverage",
    "scratch",
    ".DS_Store",
)


@dataclass(frozen=True)
class ListenConfig:
    host: str = "127.0.0.1"
    port: int = 3141

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> "ListenConfig":
        host = str(value.get("host", "127.0.0.1"))
        port = int(value.get("port", 3141))
        if not host:
            raise ValueError("listen.host must not be empty")
        if port < 0 or port > 65535:
            raise ValueError("listen.port must be between 0 and 65535")
        return cls(host=host, port=port)


@dataclass(frozen=True)
class WorkspaceConfig:
    workspace_id: str
    root: Path
    status_poll_interval_ms: int = 1000

    @classmethod
    def from_json(cls, value: dict[str, Any], *, base_dir: Path) -> "WorkspaceConfig":
        workspace_id = str(value.get("workspaceId", "local-main"))
        root_value = str(value.get("root", "."))
        status_poll_interval_ms = int(value.get("statusPollIntervalMs", 1000))
        root = Path(root_value)
        if not root.is_absolute():
            root = (base_dir / root).resolve()
        if not workspace_id:
            raise ValueError("workspace.workspaceId must not be empty")
        if status_poll_interval_ms <= 0:
            raise ValueError("workspace.statusPollIntervalMs must be positive")
        return cls(
            workspace_id=workspace_id,
            root=root,
            status_poll_interval_ms=status_poll_interval_ms,
        )


@dataclass(frozen=True)
class HubConfig:
    url: str | None = None
    heartbeat_interval_ms: int = 1000

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> "HubConfig":
        url_value = value.get("url")
        url = str(url_value) if url_value else None
        heartbeat_interval_ms = int(value.get("heartbeatIntervalMs", 1000))
        if heartbeat_interval_ms <= 0:
            raise ValueError("hub.heartbeatIntervalMs must be positive")
        return cls(url=url, heartbeat_interval_ms=heartbeat_interval_ms)


@dataclass(frozen=True)
class UiConfig:
    dist: Path | None = None
    local_forward_port: int | None = None
    forwarded_service_url: str | None = None

    @classmethod
    def from_json(cls, value: dict[str, Any], *, base_dir: Path) -> "UiConfig":
        dist_value = value.get("dist")
        dist = None
        if dist_value:
            dist = Path(str(dist_value))
            if not dist.is_absolute():
                dist = (base_dir / dist).resolve()
        local_forward_port = value.get("localForwardPort")
        port = int(local_forward_port) if local_forward_port is not None and str(local_forward_port) else None
        return cls(
            dist=dist,
            local_forward_port=port,
            forwarded_service_url=str(value.get("forwardedServiceUrl")) if value.get("forwardedServiceUrl") else None,
        )


@dataclass(frozen=True)
class FileIgnoreConfig:
    enabled: bool = True
    patterns: tuple[str, ...] = DEFAULT_FILE_IGNORE_PATTERNS

    @classmethod
    def from_json(cls, value: dict[str, Any]) -> "FileIgnoreConfig":
        enabled = bool(value.get("enabled", True))
        raw_patterns = value.get("patterns", DEFAULT_FILE_IGNORE_PATTERNS)
        if not isinstance(raw_patterns, list | tuple):
            raise ValueError("fileIgnore.patterns must be a list")
        patterns = tuple(normalize_file_ignore_patterns(raw_patterns))
        return cls(enabled=enabled, patterns=patterns)


@dataclass(frozen=True)
class ServiceConfig:
    self_peer_id: str = "me"
    mode: str = "client"
    listen: ListenConfig = field(default_factory=ListenConfig)
    workspace: WorkspaceConfig = field(
        default_factory=lambda: WorkspaceConfig("local-main", Path(".").resolve()),
    )
    hub: HubConfig = field(default_factory=HubConfig)
    ui: UiConfig = field(default_factory=UiConfig)
    file_ignore: FileIgnoreConfig = field(default_factory=FileIgnoreConfig)
    peers: list[dict[str, Any]] = field(default_factory=list)
    path: Path | None = None

    @classmethod
    def from_json(cls, value: dict[str, Any], *, path: Path | None = None) -> "ServiceConfig":
        base_dir = path.parent if path is not None else Path.cwd()
        mode = str(value.get("mode", "client"))
        if mode not in {"client", "hub"}:
            raise ValueError("mode must be client or hub")
        self_peer_id = str(value.get("selfPeerId", "me"))
        if not self_peer_id:
            raise ValueError("selfPeerId must not be empty")
        return cls(
            self_peer_id=self_peer_id,
            mode=mode,
            listen=ListenConfig.from_json(dict(value.get("listen", {}))),
            workspace=WorkspaceConfig.from_json(dict(value.get("workspace", {})), base_dir=base_dir),
            hub=HubConfig.from_json(dict(value.get("hub", {}))),
            ui=UiConfig.from_json(dict(value.get("ui", {})), base_dir=base_dir),
            file_ignore=FileIgnoreConfig.from_json(dict(value.get("fileIgnore", {}))),
            peers=list(value.get("peers", [])),
            path=path,
        )


def normalize_file_ignore_patterns(values: Any) -> list[str]:
    patterns: list[str] = []
    seen: set[str] = set()
    for item in values:
        pattern = str(item).strip().replace("\\", "/")
        if not pattern or pattern in seen:
            continue
        seen.add(pattern)
        patterns.append(pattern)
    return patterns


def load_config(path: Path | str) -> ServiceConfig:
    config_path = Path(path)
    with config_path.open("r", encoding="utf-8") as f:
        value = json.load(f)
    if not isinstance(value, dict):
        raise ValueError("config root must be an object")
    return ServiceConfig.from_json(value, path=config_path)
