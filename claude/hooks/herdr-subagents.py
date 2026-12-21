#!/usr/bin/env python3
"""Publish Claude Code's active subagent count, cache TTL and context usage to Herdr.

Runs as a Claude Code hook. Active subagents are tracked by agent_id under a
per-terminal runtime directory and written to the `herdr.subagents` label.
Main-agent assistant messages refresh the prompt cache; the last main
assistant timestamp + 1 hour is written to `herdr.cache_expires` on PreToolUse
and Stop, and cleared on SessionStart/SessionEnd. Main-agent context usage
(input + cache creation + cache read of the last assistant message) is written
to `herdr.context_pct` and cleared with the session.
"""

import datetime
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

SUBAGENT_LABEL = "herdr.subagents"
CACHE_LABEL = "herdr.cache_expires"
CONTEXT_LABEL = "herdr.context_pct"
CACHE_TTL_SECONDS = 3600
TAIL_BYTES = 512 * 1024
HC_DEFAULTS = (
    "/etc/profiles/per-user/vilsol/bin/hc",
    "/run/current-system/sw/bin/hc",
    os.path.expanduser("~/.nix-profile/bin/hc"),
)


def hc_path():
    env = os.environ.get("HC_BIN")
    if env and os.path.exists(env):
        return env
    found = shutil.which("hc")
    if found:
        return found
    for path in HC_DEFAULTS:
        if os.path.exists(path):
            return path
    return None


def state_root():
    base = os.environ.get("XDG_RUNTIME_DIR") or tempfile.gettempdir()
    return os.path.join(base, f"herdr-claude-subagents-{os.getuid()}")


def safe(value):
    return re.sub(r"[^A-Za-z0-9._-]", "_", str(value or ""))[:160] or "session"


def active_count(directory):
    try:
        return sum(1 for name in os.listdir(directory) if not name.startswith("."))
    except FileNotFoundError:
        return 0


def set_labels(terminal, values):
    hc = hc_path()
    if not hc:
        return
    assignments = [
        f"{key}={value}" if value != "" else f"{key}="
        for key, value in values.items()
    ]
    try:
        subprocess.run(
            [hc, "label", terminal, *assignments],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=2.5,
            check=False,
        )
    except Exception:
        pass


def update_subagent_label(terminal, directory):
    count = active_count(directory)
    set_labels(terminal, {SUBAGENT_LABEL: str(count) if count > 0 else ""})


def parse_timestamp(value):
    if not isinstance(value, str) or not value:
        return None
    try:
        if value.endswith("Z"):
            value = value[:-1] + "+00:00"
        return datetime.datetime.fromisoformat(value).timestamp()
    except Exception:
        return None


def last_main_assistant_info(transcript_path):
    """Return (timestamp, model, context_tokens) from the last main assistant record.

    context_tokens is input + cache_creation + cache_read, matching claude-hud.
    """
    if not isinstance(transcript_path, str) or not transcript_path:
        return None, None, None
    try:
        with open(transcript_path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - TAIL_BYTES))
            data = f.read()
        timestamp = None
        model = None
        context_tokens = 0
        for raw in reversed(data.splitlines()):
            if not raw.strip():
                continue
            try:
                obj = json.loads(raw)
            except Exception:
                continue
            if obj.get("type") != "assistant" or obj.get("isSidechain"):
                continue
            message = obj.get("message") or {}
            ts = parse_timestamp(obj.get("timestamp"))
            if timestamp is None and ts is not None:
                timestamp = ts
            if context_tokens <= 0:
                usage = message.get("usage") or {}
                total = sum(
                    int(usage.get(key) or 0)
                    for key in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
                )
                if total > 0:
                    context_tokens = total
                    model = message.get("model")
            if timestamp is not None and context_tokens > 0:
                break
        return timestamp, model, context_tokens if context_tokens > 0 else None
    except Exception:
        return None, None, None


def context_window_size(model):
    raw = os.environ.get("CLAUDE_CONTEXT_WINDOW")
    if raw:
        try:
            value = int(raw)
            if value > 0:
                return value
        except Exception:
            pass
    lower = (model or "").lower()
    version = re.search(r"claude-[a-z]+-(\d+)", lower)
    if "[1m]" in lower or (version and int(version[1]) >= 5):
        return 1_000_000
    return 200_000


def context_percent(transcript_path):
    _, model, tokens = last_main_assistant_info(transcript_path)
    if not tokens:
        return None
    window = context_window_size(model)
    return max(0, min(100, int(tokens * 100 / window + 0.5)))


def main():
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    event = payload.get("hook_event_name")
    in_subagent = bool(payload.get("agent_id"))
    session = safe(payload.get("session_id"))
    agent = safe(payload.get("agent_id"))
    root = os.path.join(state_root(), safe(terminal))
    lock_path = os.path.join(root, ".lock")

    if event == "SessionStart":
        if in_subagent:
            return
        source = payload.get("source")
        if source in ("startup", "resume", "fork", None):
            shutil.rmtree(root, ignore_errors=True)
        os.makedirs(root, exist_ok=True)
        with open(lock_path, "a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            cache_expires = ""
            context_pct = ""
            if source in ("resume", "fork"):
                transcript = payload.get("transcript_path")
                ts, _, _ = last_main_assistant_info(transcript)
                if ts is not None and ts + CACHE_TTL_SECONDS > time.time():
                    cache_expires = str(int(ts) + CACHE_TTL_SECONDS)
                pct = context_percent(transcript)
                if pct is not None:
                    context_pct = str(pct)
            count = active_count(root)
            set_labels(terminal, {
                SUBAGENT_LABEL: str(count) if count > 0 else "",
                CACHE_LABEL: cache_expires,
                CONTEXT_LABEL: context_pct,
            })
        return

    if event == "SessionEnd":
        if in_subagent:
            return
        shutil.rmtree(root, ignore_errors=True)
        set_labels(terminal, {SUBAGENT_LABEL: "", CACHE_LABEL: "", CONTEXT_LABEL: ""})
        return

    if event in ("UserPromptSubmit", "PreToolUse", "Stop"):
        if in_subagent:
            return
        # The transcript is written asynchronously and can lag the current
        # turn, so use the hook time (the request/response just ran) instead.
        expires = int(time.time()) + CACHE_TTL_SECONDS
        labels = {CACHE_LABEL: str(expires)}
        pct = context_percent(payload.get("transcript_path"))
        if pct is not None:
            labels[CONTEXT_LABEL] = str(pct)
        set_labels(terminal, labels)
        return

    if event not in ("SubagentStart", "SubagentStop"):
        return

    os.makedirs(root, exist_ok=True)
    with open(lock_path, "a+") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        marker = os.path.join(root, f"{session}__{agent or 'agent'}")
        if event == "SubagentStart":
            try:
                with open(marker, "w"):
                    pass
            except OSError:
                pass
        else:
            try:
                os.remove(marker)
            except FileNotFoundError:
                pass
        update_subagent_label(terminal, root)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
