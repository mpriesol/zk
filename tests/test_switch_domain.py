"""Offline checks. Run with python3 -B tests/test_switch_domain.py."""
import importlib.util
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("switch_domain", ROOT / "scripts/switch-domain.py")
cutover = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cutover)
BLOCK = (ROOT / "deploy/Caddyfile.zk").read_text()
HEAD = "hub.biketrek.sk {\n    reverse_proxy /sps/* localhost:9000\n"
TAIL = "    handle {\n        respond hub\n    }\n}\nother.example {\n    respond ok\n}\n"
SOURCE = HEAD + BLOCK + TAIL
ENV = "APP_URL=" + cutover.OLD + "/\nCOURSE_ID=fixture\n"


class DomainTest(unittest.TestCase):
    def test_only_replaces_zk_and_adds_top_level_hosts(self):
        result = cutover.candidate(SOURCE)
        self.assertTrue(result.startswith(HEAD))
        self.assertIn(TAIL, result)
        self.assertNotIn("handle @cestouZimyGateway", result)
        self.assertIn("handle @cestouZimyMoved", result)
        self.assertEqual(result.count("reverse_proxy zk-app:3000"), 1)
        self.assertIn("app.zimnykurz.sk, cesta.zimnykurz.sk {", result)
        self.assertEqual(result.count("redir " + cutover.NEW + "{uri} 308"), 2)

    def test_refuses_unknown_or_ambiguous_configuration(self):
        for bad in (HEAD + TAIL, HEAD + BLOCK * 2 + TAIL,
                    HEAD + BLOCK + "    handle /zk/* {\n        respond extra\n    }\n" + TAIL,
                    HEAD + BLOCK + "    reverse_proxy /other/* zk-app:3000\n" + TAIL,
                    SOURCE + "handle /zk/* {\n}\n",
                    SOURCE + "reverse_proxy zk-app:3000\n",
                    SOURCE.replace("max_size 1MB", "max_size 7MB"),
                    SOURCE.replace("hub.biketrek.sk {", "other.example {"),
                    HEAD + "route {\n" + BLOCK + "}\n" + TAIL,
                    SOURCE + "app.zimnykurz.sk {\n    respond ok\n}\n"):
            with self.subTest(source=bad), self.assertRaises(SystemExit):
                cutover.candidate(bad)

    def invoke(self, *args, failure=None, mismatch=False, concurrent_edit=False):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        repo = Path(temp.name) / "app"
        repo.mkdir()
        (repo / "deploy").symlink_to(ROOT / "deploy", target_is_directory=True)
        self.env, self.live = repo / "zk.env", Path(temp.name) / "Caddyfile"
        self.env.write_text(ENV)
        self.live.write_text(SOURCE)
        self.inode = self.live.stat().st_ino
        mounts = [{"Type": "bind", "Source": str(self.live), "Destination": "/etc/caddy/Caddyfile"}]
        self.commands = []

        def run(*command, data=None):
            nonlocal failure
            self.commands.append(command)
            if "validate" in command:
                self.assertEqual(data, cutover.candidate(SOURCE))
            if concurrent_edit and "build" in command:
                self.env.write_text(ENV + "EXTRA=concurrent\n")
            if failure in command:
                failure = None  # retry during rollback succeeds
                raise RuntimeError("simulated failure")

        def dns(host, *_args, **_kwargs):
            addr = "192.0.2.2" if mismatch and host == "cesta.zimnykurz.sk" else "192.0.2.1"
            return [(None, None, None, None, (addr, 443))]

        with (patch.multiple(cutover, ROOT=repo, ENV=self.env, run=run),
              patch.object(cutover, "output", side_effect=[json.dumps(mounts), "zk-id", "old-image"]),
              patch.object(cutover.socket, "getaddrinfo", dns),
              patch.object(os, "chdir"), patch.object(os, "umask"), patch.dict(os.environ),
              patch.object(sys, "argv", ["switch-domain.py", *args]),
              patch.object(sys, "stdout", io.StringIO())):
            cutover.main()

    def unchanged(self):
        self.assertEqual(self.live.stat().st_ino, self.inode)
        self.assertEqual(self.live.read_text(), SOURCE)
        self.assertEqual(self.env.read_text(), ENV)

    def test_preview_and_dns_mismatch_never_start_cutover(self):
        self.invoke()
        self.unchanged()
        self.assertTrue(all("validate" in cmd for cmd in self.commands))
        with self.assertRaises(SystemExit):
            self.invoke("--apply", mismatch=True)
        self.unchanged()
        self.assertTrue(all("validate" in cmd for cmd in self.commands))

    def test_apply_preserves_inode_and_backs_up_first(self):
        self.invoke("--apply")
        self.assertEqual(self.live.stat().st_ino, self.inode)
        self.assertEqual(self.live.read_text(), cutover.candidate(SOURCE))
        self.assertEqual(self.env.read_text(), ENV.replace(cutover.OLD + "/", cutover.NEW))
        backup = next(self.live.parent.glob("zk-domain-*"))
        self.assertEqual((backup / "zk.env").read_text(), ENV)
        self.assertEqual((backup / "Caddyfile").read_text(), SOURCE)
        steps = [t for cmd in self.commands for t in cmd
                 if t in ("validate", "scripts/backup.mjs", "build", "up", "reload")]
        self.assertEqual(steps, ["validate", "scripts/backup.mjs", "build", "up", "reload"])
        self.assertIn("reload", self.commands[-1])

    def test_concurrent_config_edit_stops_before_restart_and_survives(self):
        with self.assertRaises(SystemExit):
            self.invoke("--apply", concurrent_edit=True)
        self.assertEqual(self.env.read_text(), ENV + "EXTRA=concurrent\n")
        self.assertEqual(self.live.read_text(), SOURCE)
        self.assertFalse(any("up" in cmd for cmd in self.commands))

    def test_failure_restores_original_configuration_and_running_image(self):
        for step in ("scripts/backup.mjs", "build", "up", "reload"):
            with self.subTest(step=step):
                with self.assertRaisesRegex(RuntimeError, "simulated failure"):
                    self.invoke("--apply", failure=step)
                self.unchanged()
                self.assertEqual(sum("up" in c for c in self.commands),
                                 2 if step in ("up", "reload") else 0)
                self.assertEqual(sum("reload" in c for c in self.commands),
                                 2 if step == "reload" else 0)
                if step in ("up", "reload"):
                    self.assertTrue(any("tag" in c and c[-1] == "cestou-zimy:local"
                                        for c in self.commands))


if __name__ == "__main__":
    unittest.main()
