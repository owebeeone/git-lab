#!/usr/bin/env python3
"""Start GripLab from the default user config root."""

from __future__ import annotations

import argparse
import contextlib
import json
import os
import signal
import socket
import subprocess
import sys
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

try:
    import fcntl
except ImportError:  # pragma: no cover - Windows fallback.
    fcntl = None  # type: ignore[assignment]


DEFAULT_CLIENT_PORT = 3141
DEFAULT_HUB_PORT = 3140
PORT_SCAN_LIMIT = 100
SHUTDOWN_TIMEOUT_SECONDS = 5.0
DEFAULT_FILE_IGNORE_PATTERNS = [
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
]


@dataclass
class StartedProcess:
    name: str
    process: subprocess.Popen[bytes]


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    repo_root = Path(__file__).resolve().parents[1]
    config_root = resolve_config_root(args.config_root)
    ensure_private_dir(config_root)
    workspace_root = Path(args.workspace).expanduser().resolve() if args.workspace else repo_root

    hub_port = args.hub_port
    client_port = args.client_port
    if args.build or args.prod:
        run_checked([
            "npm",
            "run",
            "build",
        ], cwd=repo_root, env=ui_env(service=not args.mock, service_port=(hub_port if args.with_hub else client_port), hub_route=args.with_hub))

    if not args.mock:
        stop_previous_runtime(config_root)
        blocked_ports: set[int] = set()
        if args.with_hub or args.hub_only:
            hub_port = claim_port(args.hub_port, blocked_ports)
            blocked_ports.add(hub_port)
        if not args.hub_only and not args.no_service:
            client_port = claim_port(args.client_port, blocked_ports)
            blocked_ports.add(client_port)

    client_config = config_root / "client.json"
    hub_config = config_root / "hub.json"
    write_default_config(
        client_config,
        self_peer_id=args.peer_id,
        mode="client",
        port=client_port,
        workspace_id="local-main",
        workspace_root=workspace_root,
        ui_dist=repo_root / "dist",
    )
    write_default_config(
        hub_config,
        self_peer_id="hub",
        mode="hub",
        port=hub_port,
        workspace_id="hub-main",
        workspace_root=workspace_root,
        ui_dist=None,
    )
    sync_listen_config(client_config, client_port)
    sync_listen_config(hub_config, hub_port)
    sync_ui_config(client_config, repo_root / "dist")
    sync_collaborators(config_root, [client_config, hub_config])
    if args.with_hub:
        sync_local_hub_registration(client_config, hub_port=hub_port)

    ui_service_port = hub_port if args.with_hub else client_port
    hub_route = args.with_hub
    ui_url = None

    processes: list[StartedProcess] = []
    stopping = False

    def stop(_signum: int, _frame: object) -> None:
        nonlocal stopping
        stopping = True
        stop_processes(processes)

    signal.signal(signal.SIGINT, stop)
    signal.signal(signal.SIGTERM, stop)

    try:
        if args.mock:
            processes.append(start_ui(repo_root, service=False, prod=args.prod, service_port=ui_service_port))
        elif args.hub_only:
            processes.append(start_service(repo_root, "hub", hub_config))
        else:
            if args.with_hub:
                processes.append(start_service(repo_root, "hub", hub_config))
            if not args.no_service:
                processes.append(start_service(repo_root, "client", client_config))
            if not args.no_ui and (not args.prod or args.no_service):
                processes.append(start_ui(repo_root, service=True, prod=args.prod, service_port=ui_service_port, hub_route=hub_route))
            elif not args.no_ui and args.prod and not args.no_service:
                ui_url = f"http://127.0.0.1:{client_port}/"
        if not args.mock:
            write_runtime_sentinel(config_root, processes, hub_port=hub_port, client_port=client_port)
        print_startup_summary(config_root, client_config, hub_config, processes, ui_url=ui_url)
        while processes and not stopping:
            for item in list(processes):
                code = item.process.poll()
                if code is not None:
                    print(f"{item.name} exited with code {code}", file=sys.stderr, flush=True)
                    stop_processes(processes)
                    return int(code)
            time.sleep(0.25)
        return 0
    finally:
        stop_processes(processes)
        cleanup_runtime_sentinel(config_root)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config-root", help="Config root. Defaults to $GRIPLAB_HOME or $HOME/.griplab.")
    parser.add_argument("--workspace", help="Workspace root for generated configs. Defaults to this repo root.")
    parser.add_argument("--peer-id", default="me", help="Local peer id for the generated client config.")
    parser.add_argument("--client-port", type=int, default=DEFAULT_CLIENT_PORT)
    parser.add_argument("--hub-port", type=int, default=DEFAULT_HUB_PORT)
    parser.add_argument("--build", action="store_true", help="Run npm build before starting.")
    parser.add_argument("--prod", action="store_true", help="Run npm build and serve the production build with griplab client.")
    parser.add_argument("--mock", action="store_true", help="Run the mock UI only; do not start Python services.")
    parser.add_argument("--hub-only", action="store_true", help="Start only the hub using the default hub config.")
    parser.add_argument("--with-hub", action="store_true", help="Start the hub alongside the local client and UI.")
    parser.add_argument("--no-service", action="store_true", help="Do not start the local Python client service.")
    parser.add_argument("--no-ui", action="store_true", help="Do not start the browser UI dev/preview server.")
    return parser


def resolve_config_root(value: str | None) -> Path:
    if value:
        return Path(value).expanduser().resolve()
    env_value = os.environ.get("GRIPLAB_HOME")
    if env_value:
        return Path(env_value).expanduser().resolve()
    return (Path.home() / ".griplab").resolve()


def ensure_private_dir(path: Path) -> None:
    path.mkdir(parents=True, exist_ok=True)
    os.chmod(path, 0o700)


def write_default_config(
    path: Path,
    *,
    self_peer_id: str,
    mode: str,
    port: int,
    workspace_id: str,
    workspace_root: Path,
    ui_dist: Path | None,
) -> None:
    if path.exists():
        return
    config = {
        "selfPeerId": self_peer_id,
        "mode": mode,
        "listen": {"host": "127.0.0.1", "port": port},
        "workspace": {
            "workspaceId": workspace_id,
            "root": str(workspace_root),
            "statusPollIntervalMs": 1000,
        },
        "fileIgnore": {
            "enabled": True,
            "patterns": DEFAULT_FILE_IGNORE_PATTERNS,
        },
        "peers": [],
    }
    if ui_dist is not None:
        config["ui"] = {"dist": str(ui_dist)}
    write_json_private(path, config)


def sync_ui_config(config_path: Path, ui_dist: Path) -> None:
    if not config_path.exists():
        return
    with config_path.open("r", encoding="utf-8") as f:
        config = json.load(f)
    if not isinstance(config, dict):
        raise ValueError(f"{config_path} must contain a JSON object")
    ui = dict(config.get("ui", {})) if isinstance(config.get("ui", {}), dict) else {}
    ui["dist"] = str(ui_dist)
    config["ui"] = ui
    write_json_private(config_path, config)


def sync_listen_config(config_path: Path, port: int) -> None:
    if not config_path.exists():
        return
    with config_path.open("r", encoding="utf-8") as f:
        config = json.load(f)
    if not isinstance(config, dict):
        raise ValueError(f"{config_path} must contain a JSON object")
    listen = dict(config.get("listen", {})) if isinstance(config.get("listen", {}), dict) else {}
    listen.setdefault("host", "127.0.0.1")
    listen["port"] = port
    config["listen"] = listen
    write_json_private(config_path, config)


def sync_collaborators(config_root: Path, config_paths: list[Path]) -> None:
    collaborators_path = config_root / "collaborators.json"
    if not collaborators_path.exists():
        return
    with collaborators_path.open("r", encoding="utf-8") as f:
        collaborators = json.load(f)
    if not isinstance(collaborators, list):
        raise ValueError(f"{collaborators_path} must contain a JSON list")
    for config_path in config_paths:
        if not config_path.exists():
            continue
        with config_path.open("r", encoding="utf-8") as f:
            config = json.load(f)
        if not isinstance(config, dict):
            raise ValueError(f"{config_path} must contain a JSON object")
        config["peers"] = sorted([dict(item) for item in collaborators], key=lambda item: str(item.get("peerId", "")))
        write_json_private(config_path, config)


def sync_local_hub_registration(client_config: Path, *, hub_port: int) -> None:
    if not client_config.exists():
        return
    with client_config.open("r", encoding="utf-8") as f:
        config = json.load(f)
    if not isinstance(config, dict):
        raise ValueError(f"{client_config} must contain a JSON object")
    hub = dict(config.get("hub", {})) if isinstance(config.get("hub", {}), dict) else {}
    hub["url"] = f"ws://127.0.0.1:{hub_port}/ws"
    hub.setdefault("heartbeatIntervalMs", 1000)
    config["hub"] = hub
    write_json_private(client_config, config)


def write_json_private(path: Path, value: dict[str, Any]) -> None:
    ensure_private_dir(path.parent)
    temp = path.with_name(f".{path.name}.tmp")
    temp.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.chmod(temp, 0o600)
    os.replace(temp, path)
    os.chmod(path, 0o600)


def start_service(repo_root: Path, command: str, config: Path) -> StartedProcess:
    return StartedProcess(
        name=f"griplab {command}",
        process=subprocess.Popen([
            "uv",
            "run",
            "--with-editable",
            "services/filedelta",
            "--with-editable",
            "services/diffstream",
            "--with-editable",
            "services/griplab_service",
            "griplab",
            command,
            "--config",
            str(config),
        ], cwd=repo_root),
    )


def start_ui(repo_root: Path, *, service: bool, prod: bool, service_port: int, hub_route: bool = False) -> StartedProcess:
    env = ui_env(service=service, service_port=service_port, hub_route=hub_route)
    if prod:
        cmd = ["npm", "run", "preview", "--", "--host", "127.0.0.1", "--strictPort"]
        name = "vite preview"
    else:
        cmd = ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--strictPort"]
        name = "vite dev"
    return StartedProcess(name=name, process=subprocess.Popen(cmd, cwd=repo_root, env=env))


def ui_env(*, service: bool, service_port: int, hub_route: bool = False) -> dict[str, str]:
    env = os.environ.copy()
    if service:
        env["VITE_GL_DATA"] = "service"
        env["VITE_GL_SERVICE_URL"] = f"ws://127.0.0.1:{service_port}/ws"
        if hub_route:
            env["VITE_GL_HUB_ROUTE"] = "1"
            env["VITE_GL_HUB_PRESENCE"] = "1"
    else:
        env["VITE_GL_DATA"] = "mock"
    return env


def run_checked(cmd: list[str], *, cwd: Path, env: dict[str, str]) -> None:
    subprocess.run(cmd, cwd=cwd, env=env, check=True)


def runtime_path(config_root: Path) -> Path:
    return config_root / "runtime.json"


def runtime_lock_path(config_root: Path) -> Path:
    return config_root / "runtime.lock"


@contextlib.contextmanager
def runtime_lock(config_root: Path):
    ensure_private_dir(config_root)
    with runtime_lock_path(config_root).open("a+") as lock_file:
        if fcntl is not None:
            fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if fcntl is not None:
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)


def read_runtime_sentinel(config_root: Path) -> dict[str, Any] | None:
    path = runtime_path(config_root)
    if not path.exists():
        return None
    try:
        with path.open("r", encoding="utf-8") as f:
            value = json.load(f)
    except (OSError, json.JSONDecodeError):
        return None
    return value if isinstance(value, dict) else None


def write_runtime_sentinel(config_root: Path, processes: list[StartedProcess], *, hub_port: int, client_port: int) -> None:
    payload = {
        "launcherPid": os.getpid(),
        "startedAt": int(time.time() * 1000),
        "ports": {"hub": hub_port, "client": client_port},
        "processes": [
            {"name": item.name, "pid": item.process.pid}
            for item in processes
            if item.process.poll() is None
        ],
    }
    with runtime_lock(config_root):
        write_json_private(runtime_path(config_root), payload)


def cleanup_runtime_sentinel(config_root: Path) -> None:
    with runtime_lock(config_root):
        current = read_runtime_sentinel(config_root)
        if current and int(current.get("launcherPid", 0) or 0) == os.getpid():
            runtime_path(config_root).unlink(missing_ok=True)


def stop_previous_runtime(config_root: Path) -> None:
    with runtime_lock(config_root):
        previous = read_runtime_sentinel(config_root)
        if not previous:
            return
        pids = runtime_pids(previous)
        for pid in pids:
            terminate_pid(pid)
        wait_for_pids(pids, SHUTDOWN_TIMEOUT_SECONDS)
        for pid in pids:
            kill_pid(pid)
        wait_for_pids(pids, 1.0)
        runtime_path(config_root).unlink(missing_ok=True)


def runtime_pids(value: dict[str, Any]) -> list[int]:
    result: list[int] = []
    for item in value.get("processes", []):
        if isinstance(item, dict):
            pid = parse_pid(item.get("pid"))
            if pid:
                result.append(pid)
    launcher_pid = parse_pid(value.get("launcherPid"))
    if launcher_pid:
        result.append(launcher_pid)
    current = os.getpid()
    return sorted({pid for pid in result if pid != current})


def parse_pid(value: object) -> int | None:
    try:
        pid = int(value or 0)
    except (TypeError, ValueError):
        return None
    return pid if pid > 0 else None


def claim_port(preferred: int, blocked_ports: set[int]) -> int:
    for port in range(preferred, preferred + PORT_SCAN_LIMIT):
        if port in blocked_ports:
            continue
        if port_is_available(port):
            return port
        terminate_griplab_owners_on_port(port)
        if wait_for_port(port, timeout=1.0):
            return port
    raise RuntimeError(f"No available port found from {preferred} to {preferred + PORT_SCAN_LIMIT - 1}")


def port_is_available(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
        except OSError:
            return False
    return True


def wait_for_port(port: int, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if port_is_available(port):
            return True
        time.sleep(0.05)
    return port_is_available(port)


def terminate_griplab_owners_on_port(port: int) -> None:
    pids = listening_pids(port)
    owned = [pid for pid in pids if is_griplab_process(pid)]
    for pid in owned:
        terminate_pid(pid)
    if owned:
        wait_for_pids(owned, SHUTDOWN_TIMEOUT_SECONDS)
    for pid in owned:
        kill_pid(pid)


def listening_pids(port: int) -> list[int]:
    try:
        result = subprocess.run(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-t"],
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except (OSError, ValueError):
        return []
    pids: list[int] = []
    for line in result.stdout.splitlines():
        pid = parse_pid(line.strip())
        if pid:
            pids.append(pid)
    return sorted(set(pids))


def is_griplab_process(pid: int) -> bool:
    command = process_command(pid)
    if not command:
        return False
    markers = ("griplab hub", "griplab client", "start_griplab.py", "services/griplab_service")
    return "griplab" in command and any(marker in command for marker in markers)


def process_command(pid: int) -> str:
    try:
        result = subprocess.run(
            ["ps", "-p", str(pid), "-o", "command="],
            check=False,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
        )
    except (OSError, ValueError):
        return ""
    return result.stdout.strip()


def pid_is_running(pid: int) -> bool:
    if pid <= 0:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def terminate_pid(pid: int) -> None:
    if pid == os.getpid() or not pid_is_running(pid):
        return
    with contextlib.suppress(ProcessLookupError):
        os.kill(pid, signal.SIGTERM)


def kill_pid(pid: int) -> None:
    if pid == os.getpid() or not pid_is_running(pid):
        return
    with contextlib.suppress(ProcessLookupError, AttributeError):
        os.kill(pid, signal.SIGKILL)


def wait_for_pids(pids: list[int], timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if all(not pid_is_running(pid) for pid in pids):
            return True
        time.sleep(0.05)
    return all(not pid_is_running(pid) for pid in pids)


def stop_processes(processes: list[StartedProcess]) -> None:
    for item in processes:
        if item.process.poll() is None:
            item.process.terminate()
    deadline = time.time() + 5
    for item in processes:
        while item.process.poll() is None and time.time() < deadline:
            time.sleep(0.05)
        if item.process.poll() is None:
            item.process.kill()
    processes.clear()


def print_startup_summary(
    config_root: Path,
    client_config: Path,
    hub_config: Path,
    processes: list[StartedProcess],
    *,
    ui_url: str | None = None,
) -> None:
    summary = {
        "ok": True,
        "configRoot": str(config_root),
        "clientConfig": str(client_config),
        "hubConfig": str(hub_config),
        "started": [item.name for item in processes],
    }
    if ui_url is not None:
        summary["uiUrl"] = ui_url
    print(json.dumps(summary, indent=2, sort_keys=True), flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
