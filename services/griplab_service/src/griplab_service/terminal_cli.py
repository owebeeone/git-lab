"""CLI bridge for running commands through a GripLab logged PTY session."""

from __future__ import annotations

import argparse
import asyncio
import os
import shlex
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import IO, Any, Sequence

from aiohttp import ClientSession, ClientWebSocketResponse


DEFAULT_CLIENT_WS_URL = "ws://127.0.0.1:3141/ws"
DEFAULT_HUB_WS_URL = "ws://127.0.0.1:3140/ws"


@dataclass(frozen=True)
class TerminalRun:
    url: str
    command: str
    cwd: str = ""
    name: str | None = None
    target_peer_id: str | None = None
    peer_id: str = "me"
    shell: str | None = None
    cols: int = 120
    rows: int = 30
    timeout_seconds: float | None = None


class TerminalProtocolError(RuntimeError):
    """Raised when the service returns an error envelope."""


class MessageIds:
    def __init__(self) -> None:
        self._message_index = 0
        self._stream_index = 0

    def message(self) -> str:
        self._message_index += 1
        return f"cli-m{self._message_index:06d}"

    def stream(self) -> str:
        self._stream_index += 1
        return f"cli-s{self._stream_index:06d}"


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="griplab-terminal",
        description="Run a command through a GripLab logged terminal session.",
    )
    parser.add_argument(
        "--url",
        help="GripLab websocket URL. Defaults to the local client, or the hub when --target is set.",
    )
    parser.add_argument("--target", "--peer", dest="target_peer_id", help="Route through the hub to this peer.")
    parser.add_argument("--peer-id", default="me", help="Peer id recorded on direct local terminal sessions.")
    parser.add_argument("--name", help="Human-readable terminal/session label.")
    parser.add_argument("--cwd", default="", help="Workspace-relative directory for the terminal.")
    parser.add_argument("--shell", help="Target shell. Defaults to the advertised peer shell when possible.")
    parser.add_argument("--cols", type=int, default=120)
    parser.add_argument("--rows", type=int, default=30)
    parser.add_argument("--timeout", type=float, help="Seconds before the CLI stops waiting.")
    parser.add_argument("command", nargs=argparse.REMAINDER, help="Command to run. Quote it or pass after --.")
    return parser


def run_from_args(args: argparse.Namespace, stdout: IO[str], stderr: IO[str]) -> int:
    command = command_from_parts(args.command)
    if not command:
        print("griplab-terminal: command is required", file=stderr)
        return 2
    try:
        run = TerminalRun(
            url=resolve_service_url(args.url, args.target_peer_id),
            command=command,
            cwd=normalize_cwd(args.cwd),
            name=args.name,
            target_peer_id=args.target_peer_id,
            peer_id=args.peer_id,
            shell=args.shell,
            cols=args.cols,
            rows=args.rows,
            timeout_seconds=args.timeout,
        )
        return asyncio.run(run_terminal(run, stdout=stdout, stderr=stderr))
    except (OSError, TerminalProtocolError, TimeoutError, asyncio.TimeoutError) as exc:
        print(f"griplab-terminal: {exc}", file=stderr)
        return 1


async def run_terminal(run: TerminalRun, *, stdout: IO[str], stderr: IO[str]) -> int:
    ids = MessageIds()
    async with ClientSession() as session:
        async with session.ws_connect(run.url) as ws:
            session_id = await open_terminal(ws, ids, run)
            print(f"griplab-terminal: session {session_id}", file=stderr)
            return await stream_output_until_exit(ws, ids, run, session_id, stdout=stdout)


async def open_terminal(ws: ClientWebSocketResponse, ids: MessageIds, run: TerminalRun) -> str:
    shell = run.shell or await default_shell(ws, ids, run)
    payload: dict[str, Any] = {
        "argv": shell_argv(shell, run.command),
        "repoPath": run.cwd,
        "peerId": run.target_peer_id or run.peer_id,
        "cols": run.cols,
        "rows": run.rows,
    }
    if run.name:
        payload["name"] = run.name
    response = await request(ws, ids, routed_method(run, "term.open"), routed_payload(run, "term.open", payload))
    session_id = response.get("sessionId")
    if not isinstance(session_id, str) or not session_id:
        raise TerminalProtocolError("term.open response missing sessionId")
    return session_id


async def default_shell(ws: ClientWebSocketResponse, ids: MessageIds, run: TerminalRun) -> str:
    if not run.target_peer_id:
        return os.environ.get("SHELL") or "sh"
    stream_id = ids.stream()
    await send_request(
        ws,
        message_id=ids.message(),
        method="peer.presence.subscribe",
        payload={},
        stream_id=stream_id,
    )
    while True:
        message = await receive_json(ws, 5)
        if message.get("kind") == "error":
            error = message.get("error", {})
            raise TerminalProtocolError(str(error.get("message", "service error")))
        if message.get("kind") != "stream-event" or message.get("streamId") != stream_id:
            continue
        payload = stream_payload(message)
        peers = payload.get("peers", [])
        if not isinstance(peers, list):
            break
        for peer in peers:
            if not isinstance(peer, dict) or peer.get("id") != run.target_peer_id:
                continue
            shells = [str(item) for item in peer.get("shells", []) if item]
            os_name = str(peer.get("os", "")).lower()
            if os_name == "windows":
                return preferred_windows_shell(shells)
            return shells[0] if shells else "sh"
        break
    return "sh"


def preferred_windows_shell(shells: list[str]) -> str:
    for shell in shells:
        if shell_basename(shell) == "cmd.exe":
            return shell
    for shell in shells:
        if shell_basename(shell) in {"powershell.exe", "pwsh.exe", "powershell", "pwsh"}:
            return shell
    return shells[0] if shells else "cmd.exe"


def shell_argv(shell: str, command: str) -> list[str]:
    base = shell_basename(shell)
    if base in {"cmd", "cmd.exe"}:
        return [shell, "/C", command]
    if base in {"powershell", "powershell.exe", "pwsh", "pwsh.exe"}:
        return [shell, "-NoLogo", "-NoProfile", "-Command", command]
    return [shell, "-lc", command]


def shell_basename(shell: str) -> str:
    return shell.replace("\\", "/").rsplit("/", 1)[-1].lower()


async def stream_output_until_exit(
    ws: ClientWebSocketResponse,
    ids: MessageIds,
    run: TerminalRun,
    session_id: str,
    *,
    stdout: IO[str],
) -> int:
    stream_id = ids.stream()
    await send_request(
        ws,
        message_id=ids.message(),
        method=routed_method(run, "session.output.subscribe"),
        payload=routed_payload(run, "session.output.subscribe", {"sessionId": session_id, "repoPath": run.cwd}),
        stream_id=stream_id,
    )
    printed = 0
    try:
        while True:
            message = await receive_json(ws, run.timeout_seconds)
            if message.get("kind") == "error":
                error = message.get("error", {})
                raise TerminalProtocolError(str(error.get("message", "service error")))
            if message.get("kind") != "stream-event" or message.get("streamId") != stream_id:
                continue
            payload = stream_payload(message)
            output = str(payload.get("output", ""))
            if len(output) > printed:
                stdout.write(output[printed:])
                stdout.flush()
                printed = len(output)
            exit_code = payload.get("exitCode")
            if exit_code is not None:
                return int(exit_code)
    except asyncio.TimeoutError as exc:
        await close_terminal(ws, ids, run, session_id)
        raise TimeoutError(f"timed out waiting for terminal session {session_id}") from exc


async def close_terminal(ws: ClientWebSocketResponse, ids: MessageIds, run: TerminalRun, session_id: str) -> None:
    await request(
        ws,
        ids,
        routed_method(run, "term.close"),
        routed_payload(run, "term.close", {"sessionId": session_id}),
    )


async def request(
    ws: ClientWebSocketResponse,
    ids: MessageIds,
    method: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    message_id = ids.message()
    await send_request(ws, message_id=message_id, method=method, payload=payload)
    while True:
        message = await receive_json(ws, None)
        if message.get("messageId") != message_id:
            continue
        if message.get("kind") == "error":
            error = message.get("error", {})
            raise TerminalProtocolError(str(error.get("message", "service error")))
        if message.get("kind") != "response":
            continue
        payload_value = message.get("payload", {})
        if not isinstance(payload_value, dict):
            raise TerminalProtocolError("service response payload must be an object")
        return payload_value


async def send_request(
    ws: ClientWebSocketResponse,
    *,
    message_id: str,
    method: str,
    payload: dict[str, Any],
    stream_id: str | None = None,
) -> None:
    envelope: dict[str, Any] = {
        "messageId": message_id,
        "kind": "request",
        "method": method,
        "payload": payload,
    }
    if stream_id is not None:
        envelope["streamId"] = stream_id
    await ws.send_json(envelope)


async def receive_json(ws: ClientWebSocketResponse, timeout: float | None) -> dict[str, Any]:
    if timeout is None:
        value = await ws.receive_json()
    else:
        value = await ws.receive_json(timeout=timeout)
    if not isinstance(value, dict):
        raise TerminalProtocolError("service message must be an object")
    return value


def stream_payload(message: dict[str, Any]) -> dict[str, Any]:
    outer = message.get("payload", {})
    if not isinstance(outer, dict):
        raise TerminalProtocolError("stream envelope payload must be an object")
    payload = outer.get("payload", {})
    if not isinstance(payload, dict):
        raise TerminalProtocolError("stream event payload must be an object")
    return payload


def routed_method(run: TerminalRun, method: str) -> str:
    if not run.target_peer_id:
        return method
    if method.endswith(".subscribe"):
        return "hub.route.subscribe"
    return "hub.route.request"


def routed_payload(run: TerminalRun, method: str, payload: dict[str, Any]) -> dict[str, Any]:
    if not run.target_peer_id:
        return payload
    return {
        "targetPeerId": run.target_peer_id,
        "method": method,
        "payload": payload,
    }


def command_from_parts(parts: Sequence[str]) -> str:
    values = list(parts)
    if values and values[0] == "--":
        values = values[1:]
    if not values:
        return ""
    if len(values) == 1:
        return values[0]
    return shlex.join(values)


def normalize_cwd(value: str) -> str:
    text = value.strip()
    if text in {"", "."}:
        return ""
    path = Path(text)
    if path.is_absolute() or ".." in path.parts:
        raise TerminalProtocolError("--cwd must be relative to the GripLab workspace")
    return text.rstrip("/")


def resolve_service_url(value: str | None, target_peer_id: str | None) -> str:
    if value:
        return value
    if target_peer_id:
        return os.environ.get("GRIPLAB_HUB_URL") or os.environ.get("GRIPLAB_SERVICE_URL") or DEFAULT_HUB_WS_URL
    return os.environ.get("GRIPLAB_SERVICE_URL") or DEFAULT_CLIENT_WS_URL


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return run_from_args(args, sys.stdout, sys.stderr)


if __name__ == "__main__":
    raise SystemExit(main())
