import asyncio
from urllib.request import urlopen

import pytest
from aiohttp import ClientSession

from griplab_service.config import load_config
from griplab_service.local_client import LocalClientServer
from griplab_service.ssh_bootstrap import (
    ForwardPlan,
    allocate_local_port,
    build_local_client_payload,
    build_start_command,
    build_tunnel_command,
    classify_shell_fingerprint,
    diagnose_peer,
    prepare_remote_client,
    parse_ssh_target,
    remote_client_config,
    remote_client_config_path,
    remote_client_pid_file,
    remote_client_payload_dir,
    remote_client_start_python_command,
    remote_config_dir,
    remote_diagnostics_command,
    remote_log_dir,
    remote_python_command,
    remote_start_command,
    remote_stop_client_command,
    scp_base_command,
    shell_fingerprint_command,
    ssh_base_command,
)

from fixtures.ssh_env import SshTestEnvError, SshTestEnvironment, find_ssh_tooling, shell_quote
from test_local_client import write_config

pytestmark = pytest.mark.skipif(
    find_ssh_tooling() is None,
    reason="sshd, ssh, ssh-keygen, and git are required for SSH integration tests",
)


def test_parse_ssh_target() -> None:
    target = parse_ssh_target("alice@example.invalid:2222")
    assert target.user == "alice"
    assert target.host == "example.invalid"
    assert target.port == 2222
    assert target.destination() == "alice@example.invalid"


def test_shell_fingerprint_classification() -> None:
    assert "printf" not in shell_fingerprint_command()
    assert classify_shell_fingerprint("Linux: /bin/zsh | Win: %SHELL% / $env:SHELL") == "posix"
    assert classify_shell_fingerprint("Linux:  | Win: %SHELL% / ") == "powershell"
    assert classify_shell_fingerprint("Linux: $SHELL | Win: %SHELL% / powershell-shell") == "powershell"
    assert classify_shell_fingerprint("Linux: $SHELL | Win: cmd-shell / $env:SHELL") == "cmd"


def test_remote_diagnostics_command_uses_python_launcher() -> None:
    command = remote_diagnostics_command("workspace-root", shell_kind="cmd")

    assert command.startswith('python -c "import base64,sys;exec(base64.b64decode(sys.argv[1]))"')
    assert "printf" not in command
    assert "powershell" not in command
    assert "workspace-root" not in command


def test_remote_python_command_is_shell_neutral() -> None:
    command = remote_python_command("py -3", "print('ok')", {"path": "workspace-root"})

    assert command.startswith('py -3 -c "import base64,sys;exec(base64.b64decode(sys.argv[1]))"')
    assert "workspace-root" not in command
    assert "printf" not in command
    assert "powershell" not in command


def test_prepare_remote_client_reports_errors_in_error_field() -> None:
    result = prepare_remote_client({"peerId": "bad", "sshAddress": "bad-address"})

    assert result["ok"] is False
    assert "error" in result
    assert "clientPayload" not in result


def test_build_local_client_payload_excludes_runtime_caches(tmp_path, monkeypatch) -> None:
    root = tmp_path / "grip-lab"
    for service in ("filedelta", "diffstream", "griplab_service"):
        package = root / "services" / service
        package.mkdir(parents=True)
        (package / "pyproject.toml").write_text("[project]\nname = \"fixture\"\n", encoding="utf-8")
        (package / "__pycache__").mkdir()
        (package / "__pycache__" / "module.pyc").write_bytes(b"cache")
    venv = root / "services" / "griplab_service" / ".venv"
    venv.mkdir()
    (venv / "installed.py").write_text("large local runtime", encoding="utf-8")
    monkeypatch.setattr("griplab_service.ssh_bootstrap.local_griplab_root", lambda: root)

    build_local_client_payload(tmp_path / "payload")

    assert (tmp_path / "payload" / "services" / "griplab_service" / "pyproject.toml").exists()
    assert not (tmp_path / "payload" / "services" / "griplab_service" / ".venv").exists()
    assert not (tmp_path / "payload" / "services" / "filedelta" / "__pycache__").exists()


def test_tunnel_command_has_local_and_remote_forwards() -> None:
    plan = ForwardPlan(
        peer_id="fixture",
        local_peer_port=42001,
        remote_hub_port=43140,
        remote_client_port=3141,
        hub_host="127.0.0.1",
        hub_port=3140,
    )
    command = build_tunnel_command({"sshAddress": "alice@example.invalid:2222"}, plan)

    assert "-R" in command
    assert "127.0.0.1:43140:127.0.0.1:3140" in command
    assert "-L" in command
    assert "127.0.0.1:42001:127.0.0.1:3141" in command
    assert command[-1] == "alice@example.invalid"


def test_ssh_commands_use_agent_keys_without_explicit_identity() -> None:
    ssh_command = ssh_base_command({"sshAddress": "alice@example.invalid:2222"})
    scp_command = scp_base_command({"sshAddress": "alice@example.invalid:2222"})

    assert "IdentitiesOnly=yes" not in ssh_command
    assert "IdentitiesOnly=yes" not in scp_command


def test_ssh_commands_pin_identity_when_configured() -> None:
    payload = {"sshAddress": "alice@example.invalid:2222", "identityFile": "id_ed25519"}
    ssh_command = ssh_base_command(payload)
    scp_command = scp_base_command(payload)

    assert "IdentitiesOnly=yes" in ssh_command
    assert ssh_command[ssh_command.index("-i") + 1] == "id_ed25519"
    assert "IdentitiesOnly=yes" in scp_command
    assert scp_command[scp_command.index("-i") + 1] == "id_ed25519"


def test_remote_config_defaults_under_workspace_location() -> None:
    payload = {"location": "workspace-root"}

    assert remote_config_dir(payload) == "workspace-root/.griplab"
    assert remote_client_config_path(payload) == "workspace-root/.griplab/client.json"
    assert remote_client_payload_dir(payload) == "workspace-root/.griplab/client_payload"
    assert remote_log_dir(payload) == "workspace-root/.griplab/logs"


def test_remote_config_normalizes_windows_location() -> None:
    payload = {"location": r"C:\Users\adria\Documents\Projects\grip-dev"}

    assert remote_config_dir(payload) == "C:/Users/adria/Documents/Projects/grip-dev/.griplab"
    assert remote_client_config_path(payload) == "C:/Users/adria/Documents/Projects/grip-dev/.griplab/client.json"


def test_remote_client_config_points_ui_at_payload_dist() -> None:
    payload = {"peerId": "fixture", "location": "workspace-root"}
    plan = ForwardPlan(
        peer_id="fixture",
        local_peer_port=42001,
        remote_hub_port=43140,
        remote_client_port=3141,
        hub_host="127.0.0.1",
        hub_port=3140,
    )

    config = remote_client_config(payload, plan)

    assert config["ui"] == {
        "dist": "workspace-root/.griplab/client_payload/dist",
        "forwardedServiceUrl": "ws://127.0.0.1:3140/ws",
        "localForwardPort": 42001,
    }


def test_remote_config_honors_explicit_config_dir() -> None:
    payload = {"location": "workspace-root", "remoteConfigDir": "runtime/griplab"}

    assert remote_config_dir(payload) == "runtime/griplab"
    assert remote_client_config_path(payload) == "runtime/griplab/client.json"


def test_remote_client_start_python_command_uses_pid_file() -> None:
    payload = {"location": "workspace-root"}
    command = remote_client_start_python_command(
        python_command="python",
        uv_command="uv",
        location="workspace-root",
        config_path=remote_client_config_path(payload),
        payload_dir=remote_client_payload_dir(payload),
        log_root=remote_log_dir(payload),
        log_stdout=f"{remote_log_dir(payload)}/peer.out",
        log_stderr=f"{remote_log_dir(payload)}/peer.err",
        pid_file=remote_client_pid_file(payload),
    )

    assert command.startswith('python -c "import base64,sys;exec(base64.b64decode(sys.argv[1]))"')
    assert "mkdir" not in command
    assert "tail" not in command
    assert "powershell" not in command


def test_start_command_wraps_dual_forwards_and_logs() -> None:
    plan = ForwardPlan(
        peer_id="fixture",
        local_peer_port=42001,
        remote_hub_port=43140,
        remote_client_port=3141,
        hub_host="127.0.0.1",
        hub_port=3140,
    )
    remote = remote_start_command(
        "~/work/project",
        "python3 -m http.server 3141 --bind 127.0.0.1",
        "~/.griplab/logs",
        "~/.griplab/logs/fixture.out",
        "~/.griplab/logs/fixture.err",
    )
    command = build_start_command(["ssh"], "alice@example.invalid", plan, remote)

    assert "127.0.0.1:43140:127.0.0.1:3140" in command
    assert "127.0.0.1:42001:127.0.0.1:3141" in command
    assert "fixture.out" in command[-1]
    assert "fixture.err" in command[-1]
    assert "exec cd" not in command[-1]


def test_remote_start_command_handles_compound_commands() -> None:
    command = remote_start_command(
        "workspace",
        "cd workspace/.griplab/client_payload && uv run griplab client --config workspace/.griplab/client.json",
        "workspace/.griplab/logs",
        "workspace/.griplab/logs/client.out",
        "workspace/.griplab/logs/client.err",
    )

    assert "exec cd" not in command
    assert "cd workspace/.griplab/client_payload && uv run" in command
    assert "> workspace/.griplab/logs/client.out" in command


def test_remote_start_command_can_stop_existing_client() -> None:
    stop = remote_stop_client_command("workspace/.griplab/client.json")
    command = remote_start_command(
        "workspace",
        "cd workspace/.griplab/client_payload && uv run griplab client --config workspace/.griplab/client.json",
        "workspace/.griplab/logs",
        "workspace/.griplab/logs/client.out",
        "workspace/.griplab/logs/client.err",
        stop_existing=stop,
    )

    assert "ps" in command
    assert "ppid" in command
    assert "client_payload" in command
    assert "ancestors" in command
    assert "SIGTERM" in command
    assert "workspace/.griplab/client.json" in command
    assert command.index("SIGTERM") < command.index("uv run griplab client")


def test_peer_probe_over_fixture_sshd(tmp_path) -> None:
    try:
        env = SshTestEnvironment(tmp_path / "ssh-fixture")
    except SshTestEnvError as exc:
        pytest.skip(str(exc))

    with env as peer:
        async def run() -> None:
            service_root = tmp_path / "service"
            service_root.mkdir()
            config = load_config(write_config(service_root, status_poll_interval_ms=1000))
            server = LocalClientServer(config)
            server.start()
            try:
                async with ClientSession() as session:
                    async with session.ws_connect(server.ws_url) as ws:
                        await ws.send_json({
                            "messageId": "m000001",
                            "kind": "request",
                            "method": "peer.probe",
                            "payload": {
                                "sshAddress": f"{peer.user}@{peer.host}:{peer.port}",
                                "location": str(peer.workspace_root),
                                "identityFile": str(peer.identity_file),
                                "knownHostsFile": str(peer.known_hosts_file),
                            },
                        })
                        response = await ws.receive_json(timeout=10)
                        assert response["kind"] == "response"
                        payload = response["payload"]
                        assert payload["ok"] is True
                        assert payload["workspace"]["exists"] is True
                        assert payload["git"] is True
                        assert payload["os"] in {"macos", "linux"}
            finally:
                server.stop()

        asyncio.run(run())


def test_prepare_remote_client_copies_config_over_fixture_sshd(tmp_path) -> None:
    try:
        env = SshTestEnvironment(tmp_path / "ssh-fixture")
    except SshTestEnvError as exc:
        pytest.skip(str(exc))

    with env as peer:
        payload = {
            "peerId": "fixture",
            "sshAddress": f"{peer.user}@{peer.host}:{peer.port}",
            "location": str(peer.workspace_root),
            "identityFile": str(peer.identity_file),
            "knownHostsFile": str(peer.known_hosts_file),
            "remoteHubPort": 43141,
            "remoteClientPort": 3142,
        }
        diagnostics = diagnose_peer(payload)
        missing = [
            name
            for name in ("python", "uv", "git", "node", "npm")
            if not diagnostics.get(name, {}).get("ok", False)  # type: ignore[union-attr]
        ]
        if missing:
            pytest.skip(f"remote fixture missing required tools: {', '.join(missing)}")

        result = prepare_remote_client(payload, hub_port=3140)

        assert result["ok"] is True
        assert result["forward"]["remoteHubPort"] == 43141
        client = env.run_ssh(f"cat {shell_quote(peer.workspace_root / '.griplab' / 'client.json')}")
        forward = env.run_ssh(f"cat {shell_quote(peer.workspace_root / '.griplab' / 'forward.json')}")
        payload_file = env.run_ssh(f"cat {shell_quote(peer.workspace_root / '.griplab' / 'client_payload.json')}")
        payload_dir = env.run_ssh(f"test -f {shell_quote(peer.workspace_root / '.griplab' / 'client_payload' / 'services' / 'griplab_service' / 'pyproject.toml')}")
        assert client.returncode == 0
        assert '"selfPeerId": "fixture"' in client.stdout
        assert '"url": "ws://127.0.0.1:43141/ws"' in client.stdout
        assert forward.returncode == 0
        assert '"remoteClientPort": 3142' in forward.stdout
        assert payload_file.returncode == 0
        assert "griplab-client-placeholder" in payload_file.stdout
        assert "sha256:" in payload_file.stdout
        assert str(result["clientPayload"]["payloadHash"]).startswith("sha256:")
        assert payload_dir.returncode == 0


def test_prepare_remote_client_creates_missing_workspace_config_dir(tmp_path) -> None:
    try:
        env = SshTestEnvironment(tmp_path / "ssh-fixture")
    except SshTestEnvError as exc:
        pytest.skip(str(exc))

    with env as peer:
        missing_workspace = peer.workspace_root / "created-by-bootstrap"
        payload = {
            "peerId": "fixture",
            "sshAddress": f"{peer.user}@{peer.host}:{peer.port}",
            "location": str(missing_workspace),
            "identityFile": str(peer.identity_file),
            "knownHostsFile": str(peer.known_hosts_file),
            "remoteHubPort": 43141,
            "remoteClientPort": 3142,
        }
        diagnostics = diagnose_peer(payload)
        missing = [
            name
            for name in ("python", "uv", "git", "node", "npm")
            if not diagnostics.get(name, {}).get("ok", False)  # type: ignore[union-attr]
        ]
        if missing:
            pytest.skip(f"remote fixture missing required tools: {', '.join(missing)}")

        result = prepare_remote_client(payload, hub_port=3140)

        assert result["ok"] is True
        client = env.run_ssh(f"cat {shell_quote(missing_workspace / '.griplab' / 'client.json')}")
        assert client.returncode == 0
        assert '"root":' in client.stdout


def test_peer_bootstrap_starts_ephemeral_forwarded_process(tmp_path) -> None:
    try:
        env = SshTestEnvironment(tmp_path / "ssh-fixture")
    except SshTestEnvError as exc:
        pytest.skip(str(exc))

    with env as peer:
        async def run() -> None:
            service_root = tmp_path / "service"
            service_root.mkdir()
            remote_port = allocate_local_port()
            remote_hub_port = allocate_local_port()
            config = load_config(write_config(service_root, status_poll_interval_ms=1000))
            server = LocalClientServer(config)
            server.start()
            try:
                async with ClientSession() as session:
                    async with session.ws_connect(server.ws_url) as ws:
                        await ws.send_json({
                            "messageId": "m000001",
                            "kind": "request",
                            "method": "peer.bootstrap",
                            "payload": {
                                "peerId": "fixture",
                                "sshAddress": f"{peer.user}@{peer.host}:{peer.port}",
                                "location": str(peer.workspace_root),
                                "identityFile": str(peer.identity_file),
                                "knownHostsFile": str(peer.known_hosts_file),
                                "remotePort": remote_port,
                                "remoteHubPort": remote_hub_port,
                                "remoteLogDir": str(peer.workspace_root / ".remote-griplab" / "logs"),
                                "remoteCommand": f"python3 -m http.server {remote_port} --bind 127.0.0.1",
                            },
                        })
                        response = await ws.receive_json(timeout=10)
                        assert response["kind"] == "response"
                        payload = response["payload"]
                        assert payload["ok"] is True
                        assert payload["mode"] == "ephemeral"
                        assert payload["remoteHubPort"] == remote_hub_port
                        assert payload["health"]["status"] == "ok"
                        body = await fetch_bootstrap_url(payload["localUrl"])
                        assert "Directory listing" in body
                        stderr = env.run_ssh(f"cat {shell_quote(peer.workspace_root / '.remote-griplab' / 'logs' / 'fixture.err')}")
                        assert stderr.returncode == 0

                        await ws.send_json({
                            "messageId": "m000002",
                            "kind": "request",
                            "method": "peer.bootstrap.stop",
                            "payload": {"bootstrapId": payload["bootstrapId"]},
                        })
                        stopped = await ws.receive_json(timeout=2)
                        assert stopped["payload"] == {"stopped": True}
            finally:
                server.stop()

        asyncio.run(run())


async def fetch_bootstrap_url(url: str) -> str:
    last_error: Exception | None = None
    for _ in range(40):
        try:
            return await asyncio.to_thread(lambda: urlopen(url, timeout=1).read().decode("utf-8"))
        except Exception as exc:
            last_error = exc
            await asyncio.sleep(0.1)
    raise AssertionError(f"bootstrap URL did not become reachable: {last_error}")
