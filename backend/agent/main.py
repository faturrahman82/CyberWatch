from __future__ import annotations

import json
import logging
import os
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
    return {
        "event_id": uuid.uuid4().hex,
        "observed_at": now_iso(),
        "cpu_pct": round(cpu, 2),
        "ram_pct": round(memory, 2),
        "disk_pct": round(disk_pct, 2) if disk_pct is not None else None,
        "disk_mount": mount,
        "uptime_s": max(0, int(time.time() - psutil.boot_time())),
    }


def check_service(key: str) -> dict:
    host, port = PROBES[key]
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


def run() -> None:
    config = load_config()
    log.info("Agent aktif; interval %s detik, probe %s.", config["interval_seconds"], len(config["probes"]))
    while True:
        observed_at = now_iso()
        send(config, "heartbeat", {"event_id": uuid.uuid4().hex, "observed_at": observed_at})
        send(config, "metrics", metrics_sample())
        for key in config["probes"]:
            send(config, "service-checks", check_service(key))
        time.sleep(config["interval_seconds"])


if __name__ == "__main__":
    try:
        run()
    except KeyboardInterrupt:
        log.info("Agent dihentikan.")
    except (OSError, ValueError, json.JSONDecodeError) as error:
        log.error("Konfigurasi agent gagal dibaca (%s).", type(error).__name__)
        raise SystemExit(1) from error
