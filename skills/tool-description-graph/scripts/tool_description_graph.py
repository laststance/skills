#!/usr/bin/env python3
"""Graph the tool descriptions Claude Code sends to Anthropic.

Runs one interactive Claude Code turn through agent-proxy, reads the `tools`
array of the logged request, and writes an HTML graph plus a JSON file.
SKILL.md of tool-description-graph runs it. Standard library only.
"""

import argparse
import datetime
import fcntl
import json
import os
import pty
import re
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import termios
import time
import uuid
from pathlib import Path

CONFIG_DIR = Path(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude").expanduser()
DEFAULT_PROXY = CONFIG_DIR / "tools/agent-proxy/proxy.mjs"
PROXY_SOURCE = "https://gist.github.com/mattpocock/5b3d76ea21f5f698aefded47a9cea3b1"
DEFAULT_OUT = CONFIG_DIR / "tool-description-graph"
TEMPLATE = Path(__file__).resolve().parent.parent / "templates/graph.html"
PROMPT = "Reply with exactly: ok"
# Variables a running Claude Code session hands to its child processes. A capture
# that kept them would describe a child session, not the one the user opens.
SESSION_VARIABLES = {
    "AI_AGENT", "CLAUDECODE", "CLAUDE_PID", "CLAUDE_EFFORT", "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_CHILD_SESSION", "CLAUDE_CODE_SESSION_ATTENDED",
    "CLAUDE_CODE_MESSAGING_SOCKET", "CLAUDE_CODE_MESSAGING_TOKEN", "CLAUDE_CODE_EXECPATH",
    "CLAUDE_CODE_CHILD_NOTES_DIR", "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
}


def fail(message):
    """Stop with one line the agent can act on. Every step that cannot go on calls it."""
    sys.exit(f"tool-description-graph: {message}")


def byte_size(value):
    """Return the bytes `value` takes as compact JSON, the form Claude Code sends it in."""
    return len(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode())


def source_of(tool_name):
    """Return the MCP server a tool comes from, or `built-in`. Groups the bars by source."""
    parts = tool_name.split("__")
    return parts[1] if parts[0] == "mcp" and len(parts) > 2 else "built-in"


def deferred_names(request):
    """Return the tools sent by name only.

    Tool search keeps these out of the `tools` array, so without this list the
    graph would look as if their MCP servers were missing.
    """
    contents = [message.get("content") for message in request.get("messages", [])]
    for content in contents:
        blocks = content if isinstance(content, list) else [{"text": content}]
        for block in blocks:
            text = block.get("text") if isinstance(block, dict) else None
            found = re.search(
                r"deferred tools are now available via ToolSearch\.[^\n]*\n(.+?)(?:\n\n|\n</|\Z)", text or "", re.S
            )
            if found:
                return [line.split(":")[0].strip() for line in found[1].splitlines() if line.strip()]
    return []


def summarize(request, input_tokens, captured_at):
    """Turn a logged request into the data that the graph and the JSON file share.

    Only tool definitions and deferred names are kept: the request also holds the
    system prompt, CLAUDE.md and messages, which can contain secrets.

    @param input_tokens - Billed input tokens of the whole request, or None when the reply had no usage.
    """
    request_bytes = byte_size(request)
    # The request's own bytes-per-token ratio beats a fixed one; 4 is the usual rule of thumb.
    bytes_per_token = request_bytes / input_tokens if input_tokens else 4
    tools = []
    for tool in request["tools"]:
        description = tool.get("description", "")
        size = byte_size(tool)
        description_bytes = byte_size(description)
        tools.append({
            "name": tool["name"],
            "source": source_of(tool["name"]),
            "bytes": size,
            "descriptionBytes": description_bytes,
            "parametersBytes": size - description_bytes,
            "tokens": round(size / bytes_per_token),
            "description": description,
            "input_schema": tool.get("input_schema", {}),
        })
    tools.sort(key=lambda tool: -tool["bytes"])
    # Claude Code also lists always-loaded MCP tools as deferred; those are already in `tools`.
    in_full = {tool["name"] for tool in tools}
    return {
        "capturedAt": captured_at,
        "model": request.get("model"),
        "inputTokens": input_tokens,
        "requestBytes": request_bytes,
        "bytesPerToken": bytes_per_token,
        "tools": tools,
        "deferred": [name for name in deferred_names(request) if name not in in_full],
    }


def read_log(request_file):
    """Return the request and its billed input tokens from one agent-proxy log pair.

    `<name>.request.txt` holds the request body; `<name>.md` next to it holds the usage.
    """
    request = json.loads(request_file.read_text())
    report = request_file.with_name(request_file.name.replace(".request.txt", ".md"))
    billed = re.search(r"\*\*([\d,]+) input tokens\*\*", report.read_text()) if report.exists() else None
    return request, int(billed[1].replace(",", "")) if billed else None


def start_proxy(proxy, folder):
    """Run a private copy of agent-proxy on a free port and return (process, port).

    agent-proxy logs next to its own file, so the copy keeps this run's log apart
    from the user's logs and lets the caller delete it.
    """
    shutil.copy(proxy, folder / "proxy.mjs")
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    process = subprocess.Popen(
        ["node", "proxy.mjs"], cwd=folder, env={**os.environ, "PORT": str(port)},
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    for _ in range(50):
        try:
            socket.create_connection(("localhost", port), 0.2).close()
            return process, port
        except OSError:
            time.sleep(0.1)
    process.kill()
    fail(f"agent-proxy did not start: node {proxy}")


def start_claude(port, model, session_id):
    """Open an interactive Claude Code session in a pseudo-terminal; return (pid, fd).

    Interactive on purpose: `claude -p` sends fewer tools than the session the user works in.
    """
    base_url = f"http://localhost:{port}"
    # --settings as well as the variable: an `env` entry in settings.json would win over the variable.
    command = ["claude", "--session-id", session_id, "--settings", json.dumps({"env": {"ANTHROPIC_BASE_URL": base_url}})]
    if model:
        command += ["--model", model]
    env = {key: value for key, value in os.environ.items() if key not in SESSION_VARIABLES}
    env.update(ANTHROPIC_BASE_URL=base_url, TERM="xterm-256color")
    pid, fd = pty.fork()
    if pid == 0:
        os.execvpe("claude", command, env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 160, 0, 0))
    return pid, fd


def first_logged_request(logs):
    """Return the log file of the first request that carries tools, or None.

    Side requests, such as the one that names the session, carry none.
    """
    for report in sorted(logs.glob("*.md")):
        request_file = report.with_name(report.name.replace(".md", ".request.txt"))
        if len(json.loads(request_file.read_text()).get("tools") or []) > 1:
            return request_file
    return None


def capture(proxy, model, wait):
    """Send one prompt through agent-proxy and return (request, input tokens).

    @param wait - Seconds before the prompt is typed, so that MCP servers can connect first.
    """
    if not proxy.is_file():
        fail(f"no agent-proxy at {proxy}. Save proxy.mjs from {PROXY_SOURCE} there, or pass --proxy <proxy.mjs>")
    for command in ("node", "claude"):
        if not shutil.which(command):
            fail(f"`{command}` is not on PATH")

    folder = Path(tempfile.mkdtemp(prefix="tool-description-graph-"))  # mode 0700: the raw log holds CLAUDE.md
    session_id = str(uuid.uuid4())
    proxy_process = claude_pid = terminal = None
    try:
        proxy_process, port = start_proxy(proxy, folder)
        claude_pid, terminal = start_claude(port, model, session_id)
        started, screen, typed, entered = time.monotonic(), "", False, False
        while time.monotonic() - started < wait + 60:
            if select.select([terminal], [], [], 0.2)[0]:
                try:
                    screen += os.read(terminal, 65536).decode(errors="replace")
                except OSError:  # Linux raises EIO here when the session ends
                    fail(f"claude exited early: {plain(screen)[-300:]}")
                if os.waitpid(claude_pid, os.WNOHANG)[0]:
                    claude_pid = None
                    fail(f"claude exited early: {plain(screen)[-300:]}")
            elapsed = time.monotonic() - started
            if not typed and elapsed > wait:
                # Enter would accept the trust dialog, and that choice belongs to the user.
                if re.search(r"trustthisfolder", plain(screen).replace(" ", ""), re.I):
                    fail(f"Claude Code does not trust {os.getcwd()} yet. Open it once with `claude`, then run this again")
                os.write(terminal, PROMPT.encode())
                typed = True
            elif typed and not entered and elapsed > wait + 0.5:
                os.write(terminal, b"\r")  # apart from the text, or the input box takes both as one paste
                entered = True
            request_file = first_logged_request(folder / "logs")
            if request_file:
                return read_log(request_file)
        fail(f"no request reached agent-proxy. Last screen: {plain(screen)[-300:]}")
    finally:
        if terminal is not None:
            os.close(terminal)  # first: macOS keeps a killed process waiting while its terminal output is unread
        if claude_pid:
            os.kill(claude_pid, signal.SIGKILL)
            os.waitpid(claude_pid, 0)
        if proxy_process:
            proxy_process.kill()
            proxy_process.wait()
        shutil.rmtree(folder, ignore_errors=True)
        # Only this run's transcript: the id was made above.
        for transcript in (CONFIG_DIR / "projects").glob(f"*/{session_id}.jsonl"):
            transcript.unlink()


def plain(screen):
    """Strip terminal control sequences so error messages and the trust check see only text."""
    text = re.sub(r"\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?<>=]*[ -/]*[@-~]|\x1b.", " ", screen)
    return re.sub(r"\s+", " ", text)


def main():
    """Parse the options, capture or read a request, write both files and print the summary."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--from", dest="log", type=Path, help="graph an existing agent-proxy <name>.request.txt; sends nothing")
    parser.add_argument("--model", help="model for the capture (default: the one your settings pick)")
    parser.add_argument("--proxy", type=Path, default=DEFAULT_PROXY, help=f"agent-proxy's proxy.mjs (default: {DEFAULT_PROXY})")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"results folder (default: {DEFAULT_OUT})")
    parser.add_argument("--wait", type=float, default=12, help="seconds MCP servers get to connect (default: 12)")
    parser.add_argument("--no-open", action="store_true", help="do not open the graph in the browser")
    options = parser.parse_args()

    now = datetime.datetime.now()
    if options.log:
        request, input_tokens = read_log(options.log.expanduser())
        captured_at = datetime.datetime.fromtimestamp(options.log.expanduser().stat().st_mtime)
    else:
        request, input_tokens = capture(options.proxy.expanduser(), options.model, options.wait)
        captured_at = now
    if not request.get("tools"):
        fail("this request carries no tools")
    data = summarize(request, input_tokens, captured_at.isoformat(timespec="seconds"))

    out = options.out.expanduser()
    out.mkdir(parents=True, exist_ok=True)
    base = out / now.strftime("%Y-%m-%d_%H%M%S")
    base.with_suffix(".json").write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n")
    # `<` escaped so that a description holding `</script>` cannot end the data block.
    embedded = json.dumps(data, ensure_ascii=False).replace("<", "\\u003c")
    base.with_suffix(".html").write_text(TEMPLATE.read_text().replace("__DATA__", embedded))

    total = round(sum(tool["bytes"] for tool in data["tools"]) / data["bytesPerToken"])
    print(f"{len(data['tools'])} tools in full, about {total:,} tokens; {len(data['deferred'])} by name only")
    for tool in data["tools"][:10]:
        print(f"{tool['tokens']:>7,}  {tool['name']}")
    print(f"graph: {base}.html\ndata:  {base}.json")
    if not options.no_open:
        subprocess.run(["open" if sys.platform == "darwin" else "xdg-open", f"{base}.html"], check=False)


if __name__ == "__main__":
    main()
