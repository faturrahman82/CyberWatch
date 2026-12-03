from __future__ import annotations

import json
import hashlib
import logging
import os
import re
import socket
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

import psutil

CONFIG_PATH = Path(__file__).with_name("config.json")
PROBES = {
    "mysql_laragon": ("127.0.0.1", 3306),
    "cyberwatch_api": ("127.0.0.1", 4000),
}
APACHE_COMMON = re.compile(rb'^\S+ \S+ \S+ \[([^\]]+)\] "[^"]*" (\d{3})(?: |$)')
APACHE_WEBSITE = re.compile(rb'^([a-zA-Z0-9][a-zA-Z0-9.-]{0,252}) \[([^\]]+)\] (\d{3})$')
TRAFFIC_STATE_PATH = Path(__file__).with_name("traffic-state.json")
SECURITY_STATE_PATH = Path(__file__).with_name("security-state.json")
SECURITY_EVENT_TYPES = {
    "login_failed": ("security.login_failed", "website_auth"),
    "login_succeeded": ("security.login_succeeded", "website_auth"),
    "firewall_denied": ("security.firewall.denied", "firewall"),
    "connection_rate_limited": ("network.connection_limited", "firewall"),
    "proxy_blocked": ("security.reverse_proxy.blocked", "reverse_proxy"),
}
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("cyberwatch-agent")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def load_config() -> dict:
    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    api_url = config.get("api_url", "").rstrip("/")
    token = config.get("token", "")
    if not api_url.startswith(("http://127.0.0.1", "http://localhost", "https://")):
        raise ValueError("api_url harus lokal atau HTTPS")
    if not token.startswith("cw_agent_") or len(token) < 40:
        raise ValueError("Token agent belum di-enroll")
    config["api_url"] = api_url
    config["interval_seconds"] = min(300, max(15, int(config.get("interval_seconds", 30))))
    config["probes"] = [key for key in config.get("probes", []) if key in PROBES]
    security_logs = config.get("security_logs", [])
    if not isinstance(security_logs, list) or len(security_logs) > 20:
        raise ValueError("security_logs harus berupa maksimal 20 sumber log")
    for source in security_logs:
        if not isinstance(source, dict) or not isinstance(source.get("path"), str) or not source["path"] or source.get("source") not in ("website_auth", "firewall", "reverse_proxy"):
            raise ValueError("Setiap security_logs harus memiliki path dan source yang valid")
    if config.get("security_log_path") and config.get("security_log_source") not in ("website_auth", "firewall", "reverse_proxy"):
        raise ValueError("security_log_source harus website_auth, firewall, atau reverse_proxy")
    custom = config.get("tcp_probes", {})
    if not isinstance(custom, dict) or len(custom) > 20:
        raise ValueError("tcp_probes harus berupa maksimal 20 port lokal")
    for key, port in custom.items():
        if not re.fullmatch(r"tcp_[a-z0-9_]{1,48}", key) or type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("Nama atau port tcp_probes tidak valid")
    return config


def send(config: dict, path: str, payload: dict) -> bool:
    request = Request(
        f"{config['api_url']}/api/v1/ingest/{path}",
        data=json.dumps(payload, separators=(",", ":")).encode(),
        headers={
            "Authorization": f"Bearer {config['token']}",
            "Content-Type": "application/json",
            "X-Request-ID": f"agent-{uuid.uuid4().hex}",
        },
        method="POST",
    )
    try:
        with urlopen(request, timeout=5) as response:
            return 200 <= response.status < 300
    except HTTPError as error:
        if error.code == 401:
            log.error("Kredensial ditolak; hentikan agent dan enrollment ulang diperlukan.")
            raise SystemExit(2) from error
        log.warning("API ingest merespons HTTP %s.", error.code)
    except (TimeoutError, URLError, OSError) as error:
        log.warning("API belum dapat dijangkau (%s).", type(error).__name__)
    return False


def metrics_sample() -> dict:
    cpu = psutil.cpu_percent(interval=0.15)
    memory = psutil.virtual_memory().percent
    root = os.environ.get("SystemDrive", "C:") + "\\" if sys.platform == "win32" else "/"
    try:
        disk = psutil.disk_usage(root)
        disk_pct = disk.percent
        mount = root
    except OSError:
        disk_pct = None
        mount = None
    network = psutil.net_io_counters()
    return {
        "event_id": uuid.uuid4().hex,
        "observed_at": now_iso(),
        "cpu_pct": round(cpu, 2),
        "ram_pct": round(memory, 2),
        "disk_pct": round(disk_pct, 2) if disk_pct is not None else None,
        "disk_mount": mount,
        "uptime_s": max(0, int(time.time() - psutil.boot_time())),
        "network_bytes_sent": network.bytes_sent if network else None,
        "network_bytes_recv": network.bytes_recv if network else None,
    }


def check_service(key: str, target: tuple[str, int] | None = None) -> dict:
    host, port = target if target is not None else PROBES[key]
    started = time.perf_counter()
    try:
        with socket.create_connection((host, port), timeout=2):
            return {
                "event_id": uuid.uuid4().hex,
                "probe_config_key": key,
                "observed_at": now_iso(),
                "result": "online",
                "latency_ms": round((time.perf_counter() - started) * 1000),
                "reason_code": None,
            }
    except TimeoutError:
        reason = "timeout"
    except ConnectionRefusedError:
        reason = "connection_refused"
    except OSError:
        reason = "unavailable"
    return {
        "event_id": uuid.uuid4().hex,
        "probe_config_key": key,
        "observed_at": now_iso(),
        "result": "offline",
        "latency_ms": None,
        "reason_code": reason,
    }


def _minute_start(timestamp: datetime) -> int:
    return int(timestamp.timestamp()) // 60 * 60


def _save_traffic_state(state: dict) -> None:
    temporary = TRAFFIC_STATE_PATH.with_suffix(".tmp")
    temporary.write_text(json.dumps(state, separators=(",", ":")), encoding="utf-8")
    os.replace(temporary, TRAFFIC_STATE_PATH)


def _read_apache_lines(log_path: Path, state: dict) -> bool:
    try:
        info = log_path.stat()
    except OSError as error:
        log.warning("Apache access log belum bisa dibaca (%s).", type(error).__name__)
        return False

    identity = f"{info.st_dev}:{info.st_ino}"
    if state.get("identity") is None:
        # Skip old history on first setup; count only traffic observed from now on.
        state.update(identity=identity, offset=info.st_size, next_window_start=_minute_start(datetime.now(timezone.utc)), windows={})
        _save_traffic_state(state)
        log.info("Sumber Apache tersambung; log historis dilewati.")
        return True
    if state.get("identity") != identity or int(state.get("offset", 0)) > info.st_size:
        state["identity"] = identity
        state["offset"] = 0
        log.info("Rotasi Apache access log terdeteksi.")

    with log_path.open("rb") as source:
        source.seek(int(state.get("offset", 0)))
        chunk = source.read(1024 * 1024)
        line_end = chunk.rfind(b"\n") + 1
        if line_end == 0:
            return True
        for line in chunk[:line_end].splitlines():
            site_match = APACHE_WEBSITE.fullmatch(line)
            match = site_match or APACHE_COMMON.match(line)
            if not match:
                continue
            try:
                website = site_match.group(1).decode("ascii").lower().rstrip(".") if site_match else ""
                timestamp_value, status_value = match.groups()[-2:]
                timestamp = datetime.strptime(timestamp_value.decode("ascii"), "%d/%b/%Y:%H:%M:%S %z").astimezone(timezone.utc)
                status = int(status_value)
            except (UnicodeDecodeError, ValueError):
                continue
            minute = _minute_start(timestamp)
            if minute < int(state.get("next_window_start", 0)):
                continue
            key = str(minute)
            counts = state.setdefault("windows", {}).setdefault(key, {"requests": 0, "errors_5xx": 0})
            if website:
                counts = counts.setdefault("websites", {}).setdefault(website, {"requests": 0, "errors_5xx": 0})
                state.setdefault("websites", {})[website] = minute
            counts["requests"] += 1
            if 500 <= status <= 599:
                counts["errors_5xx"] += 1
        state["offset"] = int(state.get("offset", 0)) + line_end
        _save_traffic_state(state)
    return True


def send_traffic_windows(config: dict) -> None:
    configured_path = config.get("traffic_log_path")
    if not configured_path:
        return
    log_path = Path(configured_path)
    fallback = config.get("traffic_log_fallback_path")
    if fallback and not log_path.is_file():
        log_path = Path(fallback)
    try:
        state = json.loads(TRAFFIC_STATE_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}
    except (OSError, json.JSONDecodeError):
        log.warning("Checkpoint trafik tidak bisa dibaca; inisialisasi ulang dari akhir log.")
        state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}

    if state.get("log_path") not in (None, str(log_path)):
        state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}
    if state.get("log_path") is None and state.get("identity"):
        info = log_path.stat() if log_path.is_file() else None
        if info and state["identity"] != f"{info.st_dev}:{info.st_ino}":
            state = {"identity": None, "offset": 0, "next_window_start": 0, "windows": {}}
    state["log_path"] = str(log_path)
    try:
        if not _read_apache_lines(log_path, state):
            return
    except OSError as error:
        log.warning("Trafik Apache belum dapat diproses (%s).", type(error).__name__)
        return
    current_minute = _minute_start(datetime.now(timezone.utc))
    websites = state.setdefault("websites", {})
    for website in list(websites):
        if current_minute - websites[website] > 86_400:
            del websites[website]
    while int(state.get("next_window_start", current_minute)) + 60 <= current_minute:
        start = int(state["next_window_start"])
        if time.time() - start > 180:
            earliest = current_minute - 120
            state["windows"] = {key: value for key, value in state["windows"].items() if int(key) >= earliest}
            state["next_window_start"] = earliest
            _save_traffic_state(state)
            continue
        empty = {"requests": 0, "errors_5xx": 0}
        counts = state["windows"].get(str(start), empty)
        site_counts = counts.get("websites", {})
        targets = {site: site_counts.get(site, empty) for site in websites}
        if not targets or counts["requests"]:
            targets[""] = counts
        window_start = datetime.fromtimestamp(start, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        sent = []
        for website, stats in targets.items():
            payload = {"window_start": window_start, "request_count": stats["requests"], "error_5xx_count": stats["errors_5xx"]}
            if website:
                payload["website"] = website
            sent.append(send(config, "traffic-windows", payload))
        if not all(sent):
            break
        state["windows"].pop(str(start), None)
        state["next_window_start"] = start + 60
        _save_traffic_state(state)


def normalize_security_event(event: object, line: bytes, configured_source: str) -> dict | None:
    if not isinstance(event, dict):
        return None
    try:
        event_type = str(event.get("event_type", ""))
        category, expected_source = SECURITY_EVENT_TYPES[event_type]
    except (KeyError, TypeError):
        return None
    if expected_source != configured_source and not (configured_source == "reverse_proxy" and event_type == "firewall_denied"):
        return None
    website = str(event.get("website", "")).strip().lower()
    if website and not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", website):
        return None
    event_id = event.get("event_id")
    if not isinstance(event_id, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{8,100}", event_id):
        event_id = hashlib.sha256(line).hexdigest()
    observed_at = event.get("observed_at")
    if observed_at is not None and not isinstance(observed_at, str):
        return None
    if observed_at:
        try:
            parsed_at = datetime.fromisoformat(observed_at.replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed_at.tzinfo is None:
            return None
        observed_at = parsed_at.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    actor_ref = event.get("actor_ref")
    source_ref = event.get("source_ref")
    if actor_ref is not None and not isinstance(actor_ref, str):
        return None
    if source_ref is not None and not isinstance(source_ref, str):
        return None
    if configured_source == "website_auth" and event_type == "login_failed" and not source_ref:
        return None
    metadata = {key: event[key] for key in ("event_type", "result", "protocol", "port", "action", "decision") if key in event and isinstance(event[key], (str, int, float, bool))}
    payload = {
        "event_id": event_id,
        "category": category,
        "source_type": configured_source,
        "observed_at": observed_at or now_iso(),
        "metadata": metadata,
    }
    if actor_ref:
        payload["actor_ref"] = actor_ref[:160]
    if source_ref:
        payload["source_ref"] = source_ref[:160]
    if website:
        payload["website"] = website
    return payload


def send_security_log(config: dict) -> None:
    configured_logs = config.get("security_logs", [])
    if config.get("security_log_path"):
        configured_logs = [*configured_logs, {"path": config["security_log_path"], "source": config["security_log_source"]}]
    if not configured_logs:
        return
    try:
        state = json.loads(SECURITY_STATE_PATH.read_text(encoding="utf-8"))
    except FileNotFoundError:
        state = {}
    except (OSError, json.JSONDecodeError) as error:
        log.warning("Checkpoint log keamanan belum dapat dibaca (%s).", type(error).__name__)
        return
    changed = False
    for configured in configured_logs:
        log_path = Path(configured["path"])
        configured_source = configured["source"]
        checkpoint_key = hashlib.sha256(f"{configured_source}:{log_path}".encode()).hexdigest()[:24]
        try:
            info = log_path.stat()
            source_state = state.get(checkpoint_key)
            if not isinstance(source_state, dict):
                state[checkpoint_key] = {"identity": f"{info.st_dev}:{info.st_ino}", "offset": info.st_size}
                changed = True
                log.info("Sumber log keamanan %s tersambung; log historis dilewati.", configured_source)
                continue
            identity = f"{info.st_dev}:{info.st_ino}"
            if source_state.get("identity") != identity or int(source_state.get("offset", 0)) > info.st_size:
                source_state = {"identity": identity, "offset": 0}
            with log_path.open("rb") as source:
                source.seek(int(source_state.get("offset", 0)))
                chunk = source.read(1024 * 1024)
                line_end = chunk.rfind(b"\n") + 1
                for line in chunk[:line_end].splitlines():
                    try:
                        payload = normalize_security_event(json.loads(line), line, configured_source)
                    except (ValueError, TypeError, json.JSONDecodeError):
                        payload = None
                    if payload is None:
                        log.warning("Baris log %s dilewati karena format atau tipe sumbernya tidak sesuai.", configured_source)
                        continue
                    if not send(config, "events", payload):
                        return
                source_state["offset"] = int(source_state.get("offset", 0)) + line_end
                source_state["identity"] = identity
                state[checkpoint_key] = source_state
                changed = True
        except OSError as error:
            log.warning("Log keamanan %s belum dapat diproses (%s).", configured_source, type(error).__name__)
    if changed:
        temporary = SECURITY_STATE_PATH.with_suffix(".tmp")
        temporary.write_text(json.dumps(state), encoding="utf-8")
        os.replace(temporary, SECURITY_STATE_PATH)


def run() -> None:
    config = load_config()
    log.info("Agent aktif; interval %s detik, probe %s.", config["interval_seconds"], len(config["probes"]))
    while True:
        observed_at = now_iso()
        send(config, "heartbeat", {"event_id": uuid.uuid4().hex, "observed_at": observed_at})
        send(config, "metrics", metrics_sample())
        for key in config["probes"]:
            send(config, "service-checks", check_service(key))
        apache_available = True
        for key, port in config.get("tcp_probes", {}).items():
            result = check_service(key, ("127.0.0.1", port))
            send(config, "service-checks", result)
            if key == "tcp_apache":
                apache_available = result["result"] == "online"
        if apache_available:
            send_traffic_windows(config)
        send_security_log(config)
        time.sleep(config["interval_seconds"])


if __name__ == "__main__":
    try:
        run()
    except KeyboardInterrupt:
        log.info("Agent dihentikan.")
    except (OSError, ValueError, json.JSONDecodeError) as error:
        log.error("Konfigurasi agent gagal dibaca (%s).", type(error).__name__)
        raise SystemExit(1) from error
