"""Offline test double. Supply a short MP4, never production credentials."""

import argparse
import json
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import jsonschema

CATALOG = [
    ("fixture/video", ["t2v", "i2v", "flf2v", "r2v", "a2v", "keyframes", "animate", "v2v"]),
    ("wan-ai/wan2.1-vace-14b-diffusers", ["r2v", "v2v"]),
    ("wan-ai/wan2.1-t2v-1.3b-diffusers", ["t2v", "v2v"]),
]


class Handler(BaseHTTPRequestHandler):
    def send(self, data, code=200):
        self.send_response(code)
        self.send_header("Content-Type", "video/mp4" if isinstance(data, bytes) else "application/json")
        self.end_headers()
        self.wfile.write(data if isinstance(data, bytes) else json.dumps(data).encode())

    def item(self, req):
        args = json.loads(req["task_args"])
        assert "version" not in args
        if schema:
            jsonschema.validate(dict(args, version="4.2.3"), schema)
        assert req["task_type"] == 3
        log.append(
            {
                "fields": sorted(args.keys()),
                "references": [r["type"] for r in args.get("references", [])],
                "config": args["task_config"],
                "queue": req.get("queue_timeout"),
                "target": args.get("loras", []),
                "seed": args["task_config"]["seed"],
                "keyframes": [
                    [k["frame_index"], k["strength"]] for k in args.get("keyframes", [])
                ],
            }
        )
        ident = first_id + len(log)
        if args.get("prompt") == "not ready":
            note = {
                "type": "invalid_request_error",
                "code": "model_not_ready",
                "message": "Your task was submitted successfully. The selected model requires a one-time download because it's not yet available on the Crynux network. Your task will likely time out, but you can check its status as usual. The download will continue even if the task times out. Try again in 30 minutes to use the downloaded model.",
            }
            return {"client_task_id": ident, "error": note}
        if args.get("prompt") == "download failure":
            failed_downloads.add(ident)
        if args.get("prompt") in failures:
            failed_jobs[ident] = failures[args["prompt"]]
        if args.get("prompt") == "invalid":
            return {"error": invalid}
        return {"client_task": {"id": ident, "phase": "queued", "status": "running"}}

    def status(self, ident):
        if ident in failed_jobs:
            code, message = failed_jobs[ident]
            return dict(id=ident, status="failed", phase="failed", error_code=code, error_message=message)
        return dict(id=ident, status="success", phase="success")

    def do_GET(self):
        if self.headers.get("Authorization") != "Bearer fixture-key":
            return self.send({}, 403)
        route = self.path.removeprefix("/api/fixture/v1/")
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
        if route == "test-reads":
            return self.send(reads)
        if route.endswith("/status"):
            reads.append(["status", body["client_task_ids"]])
        elif route.startswith("inference_tasks/") and route.endswith("/video"):
            ident = int(route.split("/")[-2])
            reads.append(["download", ident])
            if ident in failed_downloads:
                return self.send({"error": {
                    "type": "server_error", "code": "result_download_failed",
                    "message": "We couldn't retrieve your result. Try downloading it again later.",
                }}, 500)
        elif route.split("/")[-1].isdigit():
            reads.append(["status", [int(route.split("/")[-1])]])
        if route == "test-log":
            return self.send(log)
        if route == "models/video":
            return self.send(
                {
                    "data": [
                        dict(
                            id=name,
                            generation_modes=modes,
                            dtype="bfloat16",
                            min_vram=24,
                            on_disk_node_count=2,
                        )
                        for name, modes in CATALOG
                    ]
                }
            )
        if route == "cost_level":
            price.update(body)
            return self.send({"data": price})
        if route == "cost_level/hints":
            return self.send({"data": dict(min_priority_gwei="1000", max_priority_gwei="500000")})
        if route.endswith("/estimate"):
            assert "version" not in json.loads(body["task_args"])
            if json.loads(body["task_args"]).get("prompt") == "invalid":
                return self.send({"error": invalid}, 400)
            return self.send(
                {"data": dict(estimated_credits="1", available_credits="100", model_ready=True)}
            )
        if route == "inference_tasks":
            row = self.item(body)
            if json.loads(body["task_args"]).get("prompt") == "lost":
                self.close_connection = True
                return
            if "error" in row:
                return self.send(row, 400)
            return self.send({"data": row["client_task"]})
        if route.endswith("/batch"):
            rows = [dict(index=i, **self.item(req)) for i, req in enumerate(body["tasks"])]
            if json.loads(body["tasks"][0]["task_args"]).get("prompt") == "partial":
                rows[1] = {"index": 1, "error": invalid}
                rows.reverse()
            return self.send({"data": rows}, 400 if any("error" in r for r in rows) else 200)
        if route.endswith("/status"):
            assert 1 < len(body["client_task_ids"]) <= 100
            return self.send(
                {
                    "data": [
                        dict(client_task_id=n, client_task=self.status(n))
                        for n in reversed(body["client_task_ids"])
                    ]
                }
            )
        if route.endswith("/video"):
            return self.send(clip)
        return self.send({"data": self.status(int(route.split("/")[-1]))})

    do_POST = do_PUT = do_GET


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("video", type=Path)
    p.add_argument("--schema", type=Path)
    options = p.parse_args()
    clip = options.video.read_bytes()
    schema = json.loads(options.schema.read_text()) if options.schema else None
    price = dict(
        cost_level_mode="static",
        priority_gwei="2000",
        auto_queue_position=50,
        auto_max_credits_per_task="100",
    )
    first_id = time.time_ns() // 1000
    failed_jobs = {}
    failed_downloads = set()
    invalid = {
        "type": "invalid_request_error",
        "code": "task_args_invalid",
        "message": "Invalid task parameters: The selected model does not support negative_prompt.",
    }
    failures = {
        "queue timeout": ("queue_timeout", "Your task remained in the queue longer than the configured queue timeout. Increase `queue_timeout` to allow more waiting time, or raise your Cost Level for higher priority, then try again."),
        "execution timeout": ("execution_timeout", "Your task took too long to complete."),
        "bad args": ("task_args_invalid", invalid["message"]),
    }
    reads = []
    log = []
    ThreadingHTTPServer(("127.0.0.1", 8193), Handler).serve_forever()
