import importlib.util
import json
import os
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

HOOKS = os.path.dirname(os.path.abspath(__file__))


def load(name):
    spec = importlib.util.spec_from_file_location(name.replace("-", "_"), os.path.join(HOOKS, f"{name}.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class GopobObserver(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.env = {**os.environ, "HOME": tmp.name, "HC_TERMINAL_ID": "t1"}
        self.state = os.path.join(tmp.name, ".local/state/herdr-gopob/t1.json")

    def start(self, **payload):
        proc = subprocess.Popen([sys.executable, os.path.join(HOOKS, "gopob-observer.py")],
                                stdin=subprocess.PIPE, env=self.env, text=True)
        proc.stdin.write(json.dumps({"session_id": "s", **payload}))
        proc.stdin.close()
        return proc

    def edit(self, n):
        return self.start(hook_event_name="PostToolUse", tool_name="mcp__gopob__edit_tree", tool_input={},
                          tool_response={"handle": "h", "revision": n, "applied": [f"allocate {n}"]})

    def test_parallel_edits_are_all_recorded(self):
        for proc in [self.edit(n) for n in range(20)]:
            proc.wait()
        with open(self.state) as f:
            applied = {event["applied"][0] for event in json.load(f)["events"]}
        self.assertEqual(applied, {f"allocate {n}" for n in range(20)})

    def test_only_compaction_keeps_the_build(self):
        for source, kept in (("compact", True), ("clear", False), ("startup", False)):
            with self.subTest(source=source):
                self.edit(1).wait()
                self.start(hook_event_name="SessionStart", source=source).wait()
                self.assertEqual(os.path.exists(self.state), kept)


class ContextWindow(unittest.TestCase):
    def test_sizes(self):
        size = load("herdr-subagents").context_window_size
        with mock.patch.dict(os.environ):
            os.environ.pop("CLAUDE_CONTEXT_WINDOW", None)
            for model in ("claude-opus-5-6", "claude-opus-5", "claude-sonnet-5", "claude-fable-5-2", "claude-opus-4-6[1m]"):
                self.assertEqual(size(model), 1_000_000, model)
            for model in ("claude-haiku-4-5-20251001", "claude-sonnet-4-5-20250929", "claude-opus-4-20250514",
                          "claude-3-5-sonnet-20241022", None):
                self.assertEqual(size(model), 200_000, model)


if __name__ == "__main__":
    unittest.main()
