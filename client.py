"""Project-local state and the authenticated Crynux AS Raw API."""

import hashlib
import json
import os
import re
import sqlite3
import threading
import time
from contextlib import closing
from pathlib import Path
from urllib.parse import urlsplit

import folder_paths
import requests
from comfy.cli_args import args

ROOT = Path(folder_paths.get_system_user_directory("crynux"))
LOCK = threading.RLock()
TASK = "/inference_tasks"
CHECK_REQUESTS = "Open your project on crynux-as.xyz and check Recent Requests before retrying."
FIELDS = ("id", "dtype", "quantization_config", "components", "loras", "min_vram")
LOCAL = {"localhost", "127.0.0.1", "::1"}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def require_private():
    if (
        args.multi_user
        or args.enable_cors_header is not None
        or not set(args.listen.split(",")) <= LOCAL
    ):
        raise ValueError("Crynux AS requires single-user ComfyUI on loopback without CORS.")
    ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)


def write_private(path, data):
    temp = path.with_suffix(".part")
    with open(temp, "wb", opener=lambda p, f: os.open(p, f, 0o600)) as f:
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    temp.replace(path)


def connection():
    require_private()
    with LOCK:
        path = ROOT / "connection.json"
        if path.exists():
            return json.loads(path.read_text("utf8"))
        return {"url": os.getenv("CRYNUX_AS_BASE_URL", ""), "key": os.getenv("CRYNUX_AS_API_KEY", "")}


def set_connection(url, key):
    require_private()
    with LOCK:
        if url or key:
            Client(url, key)
        write_private(ROOT / "connection.json", json.dumps(dict(url=url, key=key)).encode())


def current():
    return Client(**connection())


def number_id(value):
    text = str(value)
    if not re.fullmatch(r"[1-9][0-9]{0,19}", text) or int(text) >= 2**64:
        raise ValueError("Expected a positive decimal task ID.")
    return text


def model_key(row):
    return digest({k: row.get(k) for k in FIELDS})


class APIError(Exception):
    def __init__(self, status, fields):
        self.status = status
        self.message = fields["error_message"]
        self.code = fields.get("error_code")
        super().__init__(f"AS HTTP {status}: {self.message}" + (f" ({self.code})" if self.code else ""))

    def report(self):
        return {"error": self.message, **({"error_code": self.code} if self.code else {})}


class RequestError(APIError, ValueError):
    pass


class ServerError(APIError, RuntimeError):
    pass


class Client:
    def __init__(self, url, key):
        require_private()
        self.url = url.strip().rstrip("/")
        parts = urlsplit(self.url)
        if not self.url or not key:
            raise ValueError("Connect your Crynux AS account")
        local = parts.hostname in LOCAL and parts.scheme == "http"
        if (
            not (local or parts.scheme == "https")
            or not parts.hostname
            or parts.username
            or parts.query
            or parts.fragment
            or not re.fullmatch(r"/api/[\w.-]+/v1", parts.path)
        ):
            raise ValueError("Enter the full HTTPS API Base URL from Crynux AS, ending in /api/.../v1.")
        self.key = key.strip()
        if not self.key or not self.key.isascii() or re.search(r"\s", self.key):
            raise ValueError("Invalid Crynux AS API key.")
        self.scope = digest(self.url)
        self.dir = ROOT / self.scope
        self.dir.mkdir(mode=0o700, exist_ok=True)
        self.db = self.dir / "state.sqlite"
        self.sql("CREATE TABLE IF NOT EXISTS state (id TEXT PRIMARY KEY, stamp REAL, data TEXT)")

    def sql(self, query, values=()):
        with closing(sqlite3.connect(self.db)) as db, db:
            return db.execute(query, values).fetchall()

    def get(self, key, default=None):
        rows = self.sql("SELECT data FROM state WHERE id=?", (key,))
        return json.loads(rows[0][0]) if rows else default

    def put(self, key, value):
        self.sql("INSERT OR REPLACE INTO state VALUES(?,?,?)", (key, time.time(), json.dumps(value)))

    def clean(self, message):
        s = str(message or "AS request failed")
        for secret in [self.key, urlsplit(self.url).path.split("/")[2]]:
            s = s.replace(secret, "[redacted]")
        return re.sub(r"https?://\S+|data:\S+|/api/\S+", "[redacted]", s)

    def error_fields(self, error):
        if not isinstance(error, dict):
            return {"error_message": self.clean(error)}
        fields = {"error_message": self.clean(error.get("message") or error.get("code"))}
        if error.get("code"):
            fields["error_code"] = self.clean(error["code"])
        return fields

    def call(self, route, body=None, *, method=None, partial=False, binary=False):
        method = method or ("POST" if body is not None else "GET")
        safe = method == "GET" or route.endswith(("/status", "/estimate"))
        for attempt in range(3 if safe else 1):
            try:
                with requests.Session() as session:
                    session.trust_env = False
                    res = session.request(
                        method,
                        self.url + route,
                        json=body,
                        allow_redirects=False,
                        headers={"Authorization": "Bearer " + self.key},
                        timeout=(10, 180),
                    )
                if safe and res.status_code in (429, 500, 502, 503, 504) and attempt < 2:
                    time.sleep(2**attempt)
                    continue
                if binary and res.status_code == 200:
                    return res.content
                payload = res.json()
                if (
                    partial
                    and res.status_code == 400
                    and (payload.get("client_task_id") or isinstance(payload.get("data"), list))
                ):
                    return payload.get("data", payload)
                if res.status_code != 200:
                    error = payload.get("error", {})
                    fields = self.error_fields(error)
                    if res.status_code >= 500 or res.status_code == 408:
                        raise ServerError(res.status_code, fields)
                    raise RequestError(res.status_code, fields)
                return payload["data"]
            except (requests.RequestException, KeyError, TypeError) as exc:
                if not safe or attempt == 2:
                    raise RuntimeError(
                        "AS connection or response error: " + type(exc).__name__
                    ) from None
                time.sleep(2**attempt)

    def catalog(self):
        rows = self.call("/models/video")
        if rows and not any("generation_modes" in r for r in rows):
            raise ValueError("AS catalog lacks generation_modes.")
        return {
            model_key(r): r
            for r in rows
            if r.get("on_disk_node_count", 0) > 0
            and r.get("generation_modes")
            and r.get("dtype") in ("float16", "float32", "bfloat16")
        }

    def timeout(self):
        return self.get("queue_timeout") or 15 * 60

    def estimate(self, requests_list):
        items = []
        for n, req in enumerate(requests_list):
            try:
                data = self.call(TASK + "/estimate", req)
                items.append(
                    {
                        "index": n + 1,
                        "credits": int(data["estimated_credits"]),
                        "seconds": data.get("estimated_node_seconds"),
                        "ready": data.get("model_ready"),
                    }
                )
                self.put("balance", {"credits": data["available_credits"], "time": time.time()})
            except APIError as exc:
                items.append({"index": n + 1, **exc.report()})
            except (RuntimeError, ValueError) as exc:
                items.append({"index": n + 1, "error": str(exc)})
        ok = all("credits" in i for i in items)
        return {
            "items": items,
            "count": len(items),
            "total": sum(i["credits"] for i in items) if ok else None,
            "available": self.get("balance"),
        }

    def create(self, tasks):
        if len(tasks) == 1:
            result = self.call(TASK, tasks[0], partial=True)
            rows = [result if result.get("client_task_id") else {"client_task": result}]
        else:
            response = self.call(TASK + "/batch", {"tasks": tasks}, partial=True)
            by_index = {item["index"]: item for item in response}
            rows = [by_index.get(i, {}) for i in range(len(tasks))]
        records = []
        for i, item in enumerate(rows):
            job = item.get("client_task") or {}
            task_id = job.get("id") or item.get("client_task_id")
            row = {"index": i + 1}
            if task_id:
                try:
                    row.update(id=number_id(task_id), phase=job.get("phase", "queued"))
                except ValueError:
                    raise RuntimeError("Invalid task ID in creation response.") from None
                if item.get("error"):
                    note = item["error"]
                    if isinstance(note, dict):
                        if note.get("code"):
                            row["submission_code"] = self.clean(note["code"])
                        note = note.get("message") or note.get("code")
                    row["submission_note"] = self.clean(note)
            elif item.get("error"):
                fields = self.error_fields(item["error"])
                row.update(error=fields.pop("error_message"), **fields)
            else:
                row.update(error="Submission outcome unknown. " + CHECK_REQUESTS)
            records.append(row)
        return records

    def status(self, ids):
        result = {}
        for i in range(0, len(ids), 100):
            chunk = ids[i : i + 100]
            if len(chunk) == 1:
                try:
                    result[chunk[0]] = self.call(TASK + "/" + number_id(chunk[0]))
                except RequestError as exc:
                    result[chunk[0]] = dict(status="failed", error_message=exc.message, error_code=exc.code)
            else:
                items = self.call(
                    TASK + "/batch/status", {"client_task_ids": [int(number_id(t)) for t in chunk]}
                )
                for item in items:
                    result[str(item["client_task_id"])] = item.get("client_task") or dict(
                        status="failed", **self.error_fields(item.get("error"))
                    )
        if set(ids) != set(result):
            raise RuntimeError("Incomplete status response. Resume using the saved IDs.")
        return result
