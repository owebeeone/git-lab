import asyncio
import json
import os
import shlex
import shutil
import sys
from io import StringIO

import pytest
from aiohttp import ClientSession

from griplab_service.config import load_config
from griplab_service.hub import HubServer
from griplab_service.hub_registration import HubRegistrationClient
from griplab_service.local_client import LocalClientServer
from griplab_service.terminal_cli import TerminalRun, command_from_parts, normalize_cwd, run_terminal
from test_hub import write_hub_config
from test_local_client import write_config


def test_command_from_parts_preserves_single_shell_string() -> None:
    assert command_from_parts(["find goo.py"]) == "find goo.py"


def test_command_from_parts_shell_quotes_multiple_args() -> None:
    assert command_from_parts(["python", "-c", "print('ok')"]) == "python -c 'print('\"'\"'ok'\"'\"')'"


def test_normalize_cwd_rejects_paths_outside_workspace() -> None:
    with pytest.raises(Exception):
        normalize_cwd("../other")


def test_griplab_terminal_runs_logged_terminal_session(tmp_path) -> None:
    if os.name == "nt" or shutil.which("sh") is None:
        pytest.skip("griplab-terminal test requires a POSIX sh")

    async def run() -> None:
        config = load_config(write_config(tmp_path, status_poll_interval_ms=1000))
        server = LocalClientServer(config)
        stdout = StringIO()
        stderr = StringIO()
        server.start()
        try:
            command = shlex.join([sys.executable, "-c", "print('cli-terminal-ok')"])
            exit_code = await run_terminal(
                TerminalRun(
                    url=server.ws_url,
                    command=command,
                    name="codex-terminal-444",
                    timeout_seconds=2,
                ),
                stdout=stdout,
                stderr=stderr,
            )
        finally:
            server.stop()

        assert exit_code == 0
        assert "cli-terminal-ok" in stdout.getvalue()
        assert "griplab-terminal: session term-" in stderr.getvalue()

        sessions_root = config.workspace.root / ".grip-lab" / "sessions"
        session_dirs = [path for path in sessions_root.iterdir() if path.name.startswith("term-")]
        assert len(session_dirs) == 1
        metadata = json.loads((session_dirs[0] / "metadata.json").read_text(encoding="utf-8"))
        assert metadata["name"] == "codex-terminal-444"
        assert metadata["interactive"] is True
        assert metadata["targets"][0]["exitCode"] == 0
        assert "cli-terminal-ok" in (session_dirs[0] / "t000001" / "output.log").read_text(encoding="utf-8")

    asyncio.run(run())


def test_griplab_terminal_routes_to_target_peer(tmp_path) -> None:
    if os.name == "nt" or shutil.which("sh") is None:
        pytest.skip("griplab-terminal test requires a POSIX sh")

    async def run() -> None:
        hub_root = tmp_path / "hub"
        hub_root.mkdir()
        hub = HubServer(load_config(write_hub_config(hub_root)))
        hub.start()
        client_root = tmp_path / "client"
        client_root.mkdir()
        client_config_path = write_config(client_root, status_poll_interval_ms=1000)
        value = json.loads(client_config_path.read_text(encoding="utf-8"))
        value["selfPeerId"] = "magenta"
        value["hub"] = {"url": hub.ws_url, "heartbeatIntervalMs": 100}
        client_config_path.write_text(json.dumps(value), encoding="utf-8")
        client_config = load_config(client_config_path)
        local = LocalClientServer(client_config)
        registration: HubRegistrationClient | None = None
        stdout = StringIO()
        stderr = StringIO()
        local.start()
        try:
            registration = HubRegistrationClient(client_config, local_ws_url=local.ws_url)
            registration.start()
            await wait_for_presence(hub.ws_url, "magenta")
            command = shlex.join([sys.executable, "-c", "print('routed-terminal-ok')"])
            exit_code = await run_terminal(
                TerminalRun(
                    url=hub.ws_url,
                    command=command,
                    target_peer_id="magenta",
                    name="codex-terminal-routed",
                    timeout_seconds=2,
                ),
                stdout=stdout,
                stderr=stderr,
            )
        finally:
            if registration is not None:
                registration.stop()
            local.stop()
            hub.stop()

        assert exit_code == 0
        assert "routed-terminal-ok" in stdout.getvalue()
        sessions_root = client_config.workspace.root / ".grip-lab" / "sessions"
        session_dirs = [path for path in sessions_root.iterdir() if path.name.startswith("term-")]
        assert len(session_dirs) == 1
        metadata = json.loads((session_dirs[0] / "metadata.json").read_text(encoding="utf-8"))
        assert metadata["name"] == "codex-terminal-routed"
        assert metadata["peerId"] == "magenta"

    asyncio.run(run())


async def wait_for_presence(url: str, peer_id: str) -> None:
    async with ClientSession() as session:
        async with session.ws_connect(url) as ws:
            await ws.send_json({
                "messageId": "presence",
                "kind": "request",
                "method": "peer.presence.subscribe",
                "streamId": "presence-stream",
                "payload": {},
            })
            for _ in range(20):
                message = await ws.receive_json(timeout=2)
                peers = message["payload"]["payload"]["peers"]
                peer = next((item for item in peers if item["id"] == peer_id), None)
                if peer is not None and peer["online"] is True:
                    return
            raise AssertionError(f"presence for {peer_id} did not become online")
