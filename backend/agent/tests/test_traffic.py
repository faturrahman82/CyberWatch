import json
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import main as agent


class ApacheTrafficParserTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.log_path = self.root / "access.log"
        self.state_path = self.root / "traffic-state.json"
        self.state_patch = patch.object(agent, "TRAFFIC_STATE_PATH", self.state_path)
        self.state_patch.start()
        self.addCleanup(self.state_patch.stop)

    def test_skips_existing_history_and_counts_requests_and_server_errors_by_minute(self):
        self.log_path.write_text('127.0.0.1 - - [02/Dec/2026:01:00:01 +0000] "GET /old HTTP/1.1" 200 2\n', encoding="ascii")
        state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}
        agent._read_apache_lines(self.log_path, state)

        with self.log_path.open("a", encoding="ascii") as log:
            log.write('127.0.0.1 - - [02/Dec/2026:01:01:01 +0000] "GET / HTTP/1.1" 200 2\n')
            log.write('127.0.0.1 - - [02/Dec/2026:01:01:02 +0000] "GET /bad HTTP/1.1" 503 2\n')
            log.write('127.0.0.1 - - [02/Dec/2026:01:01:03 +0000] "GET /bad HTTP/1.1" 500 2\n')
        state["next_window_start"] = agent._minute_start(datetime(2026, 12, 2, 1, 1, tzinfo=timezone.utc))
        agent._read_apache_lines(self.log_path, state)

        self.assertEqual(state["windows"][str(state["next_window_start"])], {"requests": 3, "errors_5xx": 2})
        self.assertEqual(json.loads(self.state_path.read_text(encoding="utf-8"))["offset"], self.log_path.stat().st_size)

    def test_partial_line_is_kept_for_next_read(self):
        self.log_path.write_bytes(b'127.0.0.1 - - [02/Dec/2026:01:01:01 +0000] "GET / HTTP/1.1" 200 2')
        state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}
        agent._read_apache_lines(self.log_path, state)
        state["next_window_start"] = agent._minute_start(datetime(2026, 12, 2, 1, 1, tzinfo=timezone.utc))
        self.log_path.write_bytes(b'127.0.0.1 - - [02/Dec/2026:01:01:01 +0000] "GET / HTTP/1.1" 200 2\n')
        state["identity"] = f"{self.log_path.stat().st_dev}:{self.log_path.stat().st_ino}"
        state["offset"] = 0
        agent._read_apache_lines(self.log_path, state)
        self.assertEqual(sum(row["requests"] for row in state["windows"].values()), 1)


class SecurityLogParserTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.state_path = self.root / "security-state.json"
        self.state_patch = patch.object(agent, "SECURITY_STATE_PATH", self.state_path)
        self.state_patch.start()
        self.addCleanup(self.state_patch.stop)

    def test_normalizes_auth_event_without_sending_ip_as_metadata(self):
        line = b'{"event_type":"login_failed"}'
        payload = agent.normalize_security_event({
            "event_id": "auth-event-0001",
            "event_type": "login_failed",
            "observed_at": "2026-12-03T08:20:00Z",
            "website": "Portal.Example.id",
            "actor_ref": "operator@example.id",
            "source_ref": "203.0.113.42",
        }, line, "website_auth")

        self.assertEqual(payload["category"], "security.login_failed")
        self.assertEqual(payload["website"], "portal.example.id")
        self.assertEqual(payload["source_ref"], "203.0.113.42")
        self.assertNotIn("ip", json.dumps(payload["metadata"]).lower())

    def test_rejects_mismatched_source_and_login_failure_without_source(self):
        event = {"event_type": "login_failed", "source_ref": "203.0.113.42"}
        self.assertIsNone(agent.normalize_security_event(event, b"one", "firewall"))
        self.assertIsNone(agent.normalize_security_event({"event_type": "login_failed"}, b"two", "website_auth"))

    def test_reads_multiple_sources_and_checkpoints_each_file(self):
        auth_path = self.root / "website-auth.jsonl"
        firewall_path = self.root / "firewall.jsonl"
        auth_path.write_text("", encoding="utf-8")
        firewall_path.write_text("", encoding="utf-8")
        config = {"security_logs": [
            {"path": str(auth_path), "source": "website_auth"},
            {"path": str(firewall_path), "source": "firewall"},
        ]}
        sent = []
        with patch.object(agent, "send", side_effect=lambda _config, _path, payload: sent.append(payload) or True):
            agent.send_security_log(config)
            self.assertEqual(sent, [])
            with auth_path.open("a", encoding="utf-8") as auth:
                auth.write(json.dumps({"event_id": "auth-event-0001", "event_type": "login_failed", "source_ref": "203.0.113.42", "actor_ref": "person@example.id", "website": "portal.example.id"}) + "\n")
            with firewall_path.open("a", encoding="utf-8") as firewall:
                firewall.write(json.dumps({"event_id": "firewall-event-01", "event_type": "firewall_denied", "source_ref": "203.0.113.42", "port": 443}) + "\n")
            agent.send_security_log(config)
            agent.send_security_log(config)

        self.assertEqual([row["source_type"] for row in sent], ["website_auth", "firewall"])
        self.assertEqual(len(json.loads(self.state_path.read_text(encoding="utf-8"))), 2)


if __name__ == "__main__":
    unittest.main()
