#!/usr/bin/env python3
"""Mirror the active Claude agent's go-pob MCP build into a local state file.

Runs from Claude Code hooks for mcp__gopob__* tools (PreToolUse, PostToolUse,
PostToolUseFailure) and session lifecycle events. The Herdr `gopob` mod reads
~/.local/state/herdr-gopob/<terminal>.json to render the right-sidebar panel.
"""

import fcntl
import json
import os
import re
import sys
import tempfile
import time

STATE_DIR = os.path.join(os.path.expanduser("~"), ".local", "state", "herdr-gopob")
TOOL_PREFIX = "mcp__gopob__"
MAX_EVENTS = 30
TAIL_SRC = 240


def safe(value):
    return re.sub(r"[^A-Za-z0-9._-]", "_", str(value or ""))[:160] or "terminal"


def now_ms():
    return int(time.time() * 1000)


def state_path(terminal):
    return os.path.join(STATE_DIR, safe(terminal) + ".json")


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            value = json.load(f)
        return value if isinstance(value, dict) else {}
    except Exception:
        return {}


def save_json(path, state):
    try:
        os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
        fd, tmp = tempfile.mkstemp(prefix=".tmp-", dir=STATE_DIR)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(state, f, separators=(",", ":"))
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except Exception:
            pass


def try_json(value):
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text or text[0] not in "[{":
        return None
    try:
        return json.loads(text)
    except Exception:
        return None


def decode_result(value):
    """Decode the JSON object inside an MCP tool response, whatever wrapper it uses."""
    if isinstance(value, dict):
        for key in ("structuredContent", "structured_content"):
            if isinstance(value.get(key), dict):
                return value[key]
        content = value.get("content")
        if isinstance(content, list):
            text = "".join(
                part.get("text", "")
                for part in content
                if isinstance(part, dict) and part.get("type") == "text"
            )
            parsed = try_json(text)
            if isinstance(parsed, dict):
                return parsed
        if isinstance(content, str):
            parsed = try_json(content)
            if isinstance(parsed, dict):
                return parsed
        if any(key in value for key in ("handle", "delta", "summary", "stats", "revision", "applied", "error", "export_file")):
            return value
        text = value.get("text")
        if isinstance(text, str):
            parsed = try_json(text)
            if isinstance(parsed, dict):
                return parsed
        return None
    if isinstance(value, str):
        parsed = try_json(value)
        return parsed if isinstance(parsed, dict) else None
    if isinstance(value, list):
        text = "".join(
            part.get("text", "")
            for part in value
            if isinstance(part, dict) and part.get("type") == "text"
        )
        parsed = try_json(text)
        return parsed if isinstance(parsed, dict) else None
    return None


def error_text(payload, result=None):
    if isinstance(result, dict):
        error = result.get("error")
        if isinstance(error, dict):
            code = error.get("code") or "error"
            message = error.get("message") or ""
            return f"{code}: {message}".strip(": ")
        if isinstance(error, str) and error:
            return error
    error = payload.get("error")
    if isinstance(error, dict):
        return str(error.get("message") or error)
    if isinstance(error, str) and error:
        return error
    return "MCP tool failed"


def clean_delta(rows):
    out = []
    if not isinstance(rows, list):
        return out
    for row in rows[:16]:
        if not isinstance(row, dict):
            continue
        item = {}
        for key in ("stat", "before", "after", "pct"):
            if key in row:
                value = row[key]
                if isinstance(value, (int, float)) or value is None:
                    item[key] = value
                else:
                    item[key] = str(value)[:80]
        if item.get("stat"):
            out.append(item)
    return out


def source_label(source):
    if not isinstance(source, str) or not source:
        return None
    if source.startswith("http://") or source.startswith("https://"):
        return source.rstrip("/").rsplit("/", 1)[-1][:80]
    return source.rstrip("/").rsplit("/", 1)[-1][:80]


def merge_warnings(state, added, removed):
    warnings = state.get("warnings")
    if not isinstance(warnings, list):
        warnings = []
    for item in removed or []:
        if item in warnings:
            warnings.remove(item)
    for item in added or []:
        if item not in warnings:
            warnings.append(item)
    state["warnings"] = warnings[:40]


def apply_result(state, tool, tool_input, result, now):
    if not isinstance(result, dict):
        return
    inp = tool_input if isinstance(tool_input, dict) else {}

    if tool in ("import_build", "new_build"):
        handle = result.get("handle")
        old = state.get("handle")
        if isinstance(handle, str) and handle:
            if old != handle:
                state["events"] = []
                state["baseline"] = {}
                state["stats"] = {}
                state["resists"] = {}
                state["warnings"] = []
            state["handle"] = handle
        summary = result.get("summary")
        if isinstance(summary, dict):
            build = state.get("build") if isinstance(state.get("build"), dict) else {}
            for key in ("game", "class", "ascendancy", "level", "main_skill"):
                if key in summary and summary[key] is not None:
                    build[key] = summary[key]
            name = inp.get("name") or source_label(inp.get("source"))
            if name:
                build["name"] = str(name)
            state["build"] = build
            stats = summary.get("stats")
            if isinstance(stats, dict):
                state["stats"] = {k: v for k, v in stats.items() if isinstance(v, (int, float))}
                state["baseline"] = dict(state["stats"])
            if isinstance(summary.get("points"), dict):
                state["points"] = summary["points"]
            if isinstance(summary.get("warnings"), list):
                state["warnings"] = summary["warnings"][:40]
        revision = result.get("revision")
        if isinstance(revision, (int, float)):
            state["revision"] = int(revision)
        return

    handle = result.get("handle")
    if isinstance(handle, str) and handle:
        state["handle"] = handle
    revision = result.get("revision")
    if isinstance(revision, (int, float)):
        state["revision"] = int(revision)

    dry_run = bool(result.get("dry_run") or inp.get("dry_run"))
    stats = state.get("stats") if isinstance(state.get("stats"), dict) else {}
    baseline = state.get("baseline") if isinstance(state.get("baseline"), dict) else {}
    result_stats = result.get("stats")
    if isinstance(result_stats, dict):
        for key, value in result_stats.items():
            if isinstance(value, (int, float)):
                stats[key] = value
        state["stats"] = stats

    delta = clean_delta(result.get("delta"))
    if not dry_run:
        for row in delta:
            stat = row.get("stat")
            if not stat:
                continue
            before = row.get("before")
            after = row.get("after")
            if stat not in baseline and isinstance(before, (int, float)):
                baseline[stat] = before
            if isinstance(after, (int, float)):
                stats[stat] = after
        unchanged = result.get("unchanged")
        if isinstance(unchanged, dict):
            for key, value in unchanged.items():
                if isinstance(value, (int, float)):
                    stats[key] = value
        if isinstance(result.get("resists"), dict):
            state["resists"] = result["resists"]
        if isinstance(result.get("points"), dict):
            state["points"] = result["points"]
        if result.get("warnings_added") or result.get("warnings_removed"):
            merge_warnings(state, result.get("warnings_added"), result.get("warnings_removed"))
        state["stats"] = stats
        state["baseline"] = baseline

    if isinstance(result.get("summary"), dict) and tool == "revert_build":
        # A revert has no delta; refresh the summary values when the server sends them.
        summary = result["summary"]
        if isinstance(summary.get("stats"), dict):
            state["stats"] = {k: v for k, v in summary["stats"].items() if isinstance(v, (int, float))}
        if isinstance(summary.get("points"), dict):
            state["points"] = summary["points"]

    applied = result.get("applied")
    applied = [str(item)[:160] for item in applied[:20]] if isinstance(applied, list) else []
    if tool == "revert_build" and not applied:
        applied = [f"revert to revision {state.get('revision', '?')}"]

    if applied or delta or tool in ("revert_build",):
        event = {
            "at": now,
            "tool": tool,
            "applied": applied,
            "delta": delta,
            "dryRun": dry_run,
            "revision": state.get("revision"),
        }
        added = result.get("warnings_added")
        removed = result.get("warnings_removed")
        if isinstance(added, list) and added:
            event["warningsAdded"] = [str(x)[:200] for x in added[:6]]
        if isinstance(removed, list) and removed:
            event["warningsRemoved"] = [str(x)[:200] for x in removed[:6]]
        events = state.get("events") if isinstance(state.get("events"), list) else []
        events.append(event)
        state["events"] = events[-MAX_EVENTS:]

    if tool == "export_build":
        path = result.get("export_file") or result.get("path")
        state["lastExport"] = {
            "at": now,
            "format": result.get("format") or inp.get("format"),
            "path": str(path)[:300] if path else None,
        }


def main():
    terminal = os.environ.get("HC_TERMINAL_ID")
    if not terminal:
        return
    try:
        payload = json.load(sys.stdin)
    except Exception:
        return
    if not isinstance(payload, dict):
        return
    os.makedirs(STATE_DIR, mode=0o700, exist_ok=True)
    # Parallel tool calls run this hook concurrently; hold the lock across load and save.
    with open(os.path.join(STATE_DIR, ".lock"), "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        handle_event(payload, terminal)


def handle_event(payload, terminal):
    event = payload.get("hook_event_name")
    path = state_path(terminal)
    # Compaction restarts the session around the same build.
    if event == "SessionStart" and payload.get("source") == "compact":
        return
    if event in ("SessionStart", "SessionEnd"):
        try:
            if os.path.exists(path):
                os.unlink(path)
        except Exception:
            pass
        return
    tool_name = payload.get("tool_name")
    if event == "Stop":
        state = load_json(path)
        if state:
            state["active"] = False
            state["tool"] = None
            state["updatedAt"] = now_ms()
            save_json(path, state)
        return
    if not isinstance(tool_name, str) or not tool_name.startswith(TOOL_PREFIX):
        return
    short = tool_name[len(TOOL_PREFIX):]
    state = load_json(path)
    session = payload.get("session_id")
    if state.get("session") and session and state.get("session") != session:
        state = {}
    state["terminal"] = terminal
    if isinstance(session, str) and session:
        state["session"] = session
    if isinstance(payload.get("transcript_path"), str):
        state["transcript"] = payload["transcript_path"]
    now = now_ms()
    tool_input = payload.get("tool_input") if isinstance(payload.get("tool_input"), dict) else {}

    if event == "PreToolUse":
        state["active"] = True
        state["tool"] = short
        state["startedAt"] = now
        state["updatedAt"] = now
        state["error"] = None
        if isinstance(tool_input.get("handle"), str) and tool_input["handle"]:
            state["handle"] = tool_input["handle"]
        save_json(path, state)
        return

    if event in ("PostToolUse", "PostToolUseFailure"):
        state["active"] = False
        state["tool"] = None
        state["lastTool"] = short
        state["updatedAt"] = now
        if event == "PostToolUseFailure":
            state["error"] = error_text(payload)
            save_json(path, state)
            return
        raw = payload.get("tool_response")
        if raw is None:
            raw = payload.get("tool_result")
        result = decode_result(raw)
        if isinstance(result, dict) and "error" in result:
            state["error"] = error_text(payload, result)
            save_json(path, state)
            return
        state["error"] = None
        apply_result(state, short, tool_input, result or {}, now)
        save_json(path, state)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        pass
    sys.exit(0)
