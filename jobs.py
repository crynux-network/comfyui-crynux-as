"""Keep task submissions separate from read-only result collection."""

import io
import json
import threading
import time
import uuid

import av
import comfy.model_management as mm
from comfy_api.latest import InputImpl
from server import PromptServer

from . import media
from .client import CHECK_REQUESTS, TASK, APIError, current, digest, number_id, write_private
from .tasks import build, expand

SUBMISSION = threading.Lock()
COLLECTION_LOCK = threading.Lock()
ACTIVE_COLLECTIONS = {}


def watch_collection(scope, workflow, uid, client_id):
    with COLLECTION_LOCK:
        run = ACTIVE_COLLECTIONS.get((scope, workflow, uid))
        if not run:
            return {}
        if isinstance(client_id, str) and client_id:
            run["clients"].add(client_id)
        return run["event"]


def notify(node, message):
    server = PromptServer.instance
    server.send_sync("crynux.progress", {"node": str(node), "message": message}, server.client_id)


def latest_key(workflow, uid, mode):
    return "latest:" + digest([workflow, str(uid), mode])


def submit(mode, inputs, uid, workflow, estimate=False, submit_id=None):
    api = current()
    configs = expand(inputs, mode)
    key = configs[0]["model"].split(" | ")[-1].strip()
    if any(x["model"] != configs[0]["model"] for x in configs):
        raise ValueError("Select one model for all tasks in this batch.")
    timeout = api.timeout()
    row = api.catalog().get(key)
    tasks = [build(mode, v, row, timeout) for v in configs]
    fingerprint = digest([{k: v for k, v in task.items() if k != "queue_timeout"} for task in tasks])
    # A normal Run reaches this function only on a ComfyUI cache miss.
    # A button press carries a fresh ID, kept stable if that same request is replayed.
    latest_slot = latest_key(workflow, uid, mode)
    order = "order:" + digest([latest_slot, submit_id or uuid.uuid4().hex])
    quote_key = "quote:" + digest([workflow, uid])
    with SUBMISSION:
        if not estimate:
            previous = api.get(order) if submit_id else None
            if previous and not previous["pending"]:
                return previous
            last = api.get(latest_slot)
            receipt = api.get(last) if last else None
            if previous or (
                receipt and receipt.get("pending") and receipt.get("payload") == fingerprint
            ):
                raise RuntimeError("Unknown submission outcome. " + CHECK_REQUESTS)
        quote = api.get(quote_key)
        if estimate or quote:
            summary = api.estimate(tasks)
            for line, config in zip(summary["items"], configs):
                line.update(seed=config["seed"], model=row["id"])
            check = dict(
                payload=fingerprint,
                total=summary["total"],
                count=len(tasks),
                price=digest(api.call("/cost_level")),
            )
            if estimate:
                if tasks and "mask_video" in json.loads(tasks[0]["task_args"]):
                    preview = media.preview_mask(json.loads(tasks[0]["task_args"])["mask_video"])
                    server = PromptServer.instance
                    server.send_sync(
                        "crynux.mask", {"node": str(uid), "image": preview}, server.client_id
                    )
                api.put(quote_key, check)
                return summary
            if quote != check or check["total"] is None:
                raise ValueError("Quote changed or incomplete. Estimate again before submitting.")
        mm.throw_exception_if_processing_interrupted()
        record = {
            "scope": api.scope,
            "model": row["id"],
            "mode": mode,
            "pending": True,
            "payload": fingerprint,
            "count": len(tasks),
            "node": str(uid),
            "items": [],
        }
        api.put(order, record)
        api.put(latest_slot, order)
        try:
            record["items"] = api.create(tasks)
        except ValueError:
            api.put(latest_slot, last)
            api.sql("DELETE FROM state WHERE id=?", (order,))
            raise
        except APIError as exc:
            raise type(exc)(exc.status, {
                "error_message": f"{exc.message} Submission outcome unknown. {CHECK_REQUESTS}",
                "error_code": exc.code,
            }) from None
        except Exception:
            raise RuntimeError("Submission outcome unknown. " + CHECK_REQUESTS) from None
        record["pending"] = False
        api.put(order, record)
        api.sql("DELETE FROM state WHERE id=?", (quote_key,))
        return record


def resume_groups(api, workflow, sources):
    groups = []
    for port, uid, mode in sorted(sources):
        key = api.get(latest_key(workflow, uid, mode))
        record = api.get(key) if key else None
        if not record:
            raise ValueError(
                f"No submitted task for node #{uid} in this workflow. Click Submit there first."
            )
        if record.get("pending"):
            raise ValueError(f"Submission from node #{uid} is unconfirmed. {CHECK_REQUESTS}")
        groups.append(dict(record, port=port))
    return groups


def combine(api, groups):
    if not groups:
        raise ValueError("Connect the tasks output of a Crynux AS video node.")
    rows = []
    for port, group in enumerate(groups, 1):
        if group["scope"] != api.scope:
            raise ValueError("Use the same Crynux AS API Base URL that you used to submit these tasks.")
        for item in group["items"]:
            rows.append(dict(item, port=group.get("port", port), position=len(rows) + 1))
    return rows


def valid_video(source):
    try:
        with av.open(source) as container:
            return bool(container.streams.video) and next(container.decode(video=0), None) is not None
    except (ValueError, OSError, av.error.FFmpegError):
        return False


def download(api, tid, path):
    data = api.call(f"{TASK}/{tid}/video", binary=True)
    if not valid_video(io.BytesIO(data)):
        raise ValueError("Invalid video. Retry the download.")
    write_private(path, data)


def collect(api, rows, interval, uid, extract, workflow):
    server = PromptServer.instance
    key = (api.scope, workflow, str(uid))
    token = uuid.uuid4().hex
    run = {"clients": {server.client_id} if server.client_id else set()}

    def publish(message, active=True, last_poll=None):
        event = dict(
            workflow=workflow, node=str(uid), token=token, active=active,
            message=message, last_poll=last_poll,
        )
        with COLLECTION_LOCK:
            run["event"] = event
            if active:
                ACTIVE_COLLECTIONS[key] = run
            elif ACTIVE_COLLECTIONS.get(key) is run:
                del ACTIVE_COLLECTIONS[key]
            clients = tuple(run["clients"])
        for client in clients:
            server.send_sync("crynux.collection", event, client)

    result = None
    stopped = "Collection stopped."
    try:
        publish("Collecting submitted tasks…")
        result = collect_results(api, rows, interval, extract, publish)
        return result
    except APIError as exc:
        stopped = {"request_error": exc.report()}
        raise
    finally:
        ui = result["ui"] if result else {}
        publish(ui.get("crynux", [stopped])[0], False, ui.get("last_poll", [None])[0])


def status_row(api, row, job):
    if not job:
        return dict(row)
    item = dict(row, phase=job.get("phase") or job["status"])
    for field in ("status", "estimated_completion_at", "settlement_status", "cached"):
        if job.get(field) is not None:
            item[field] = job[field]
    if job.get("error_code"):
        item["error_code"] = api.clean(job["error_code"])
    if job.get("error_message"):
        item["error"] = api.clean(job["error_message"])
    return item


def collect_results(api, rows, interval, extract, publish):
    paths = {tid: api.dir / (number_id(tid) + ".mp4") for r in rows if (tid := r.get("id"))}
    pending = []
    statuses = {}
    last_poll = None
    for tid, path in paths.items():
        mm.throw_exception_if_processing_interrupted()
        if path.is_file() and valid_video(str(path)):
            statuses[tid] = {"status": "success", "phase": "success", "cached": True}
        else:
            pending.append(tid)
    while pending:
        mm.throw_exception_if_processing_interrupted()
        statuses.update(api.status(pending))
        last_poll = time.time_ns() // 1_000_000
        pending = [i for i in pending if statuses[i]["status"] == "running"]
        # Poll each ID once, but keep the same order and count as the final report.
        state = [status_row(api, row, statuses.get(row.get("id"))) for row in rows]
        publish({"last_poll": last_poll, "tasks": state})
        if not pending:
            break
        for _ in range(interval * 4):
            mm.throw_exception_if_processing_interrupted()
            time.sleep(0.25)
    videos, frames, positions = [], [], []
    cached = {}
    rows = [status_row(api, row, statuses.get(row.get("id"))) for row in rows]
    for row in rows:
        tid = row.get("id")
        if not tid:
            continue
        job = statuses[tid]
        if job["status"] != "success":
            continue
        mm.throw_exception_if_processing_interrupted()
        try:
            if tid not in cached:
                path = paths[tid]
                if not job.get("cached"):
                    download(api, tid, path)
                cached[tid] = (InputImpl.VideoFromFile(str(path)), path)
            clip, path = cached[tid]
            videos.append(clip)
            positions.append(row["position"])
        except APIError as exc:
            row.update(exc.report())
            continue
        except (RuntimeError, ValueError, OSError) as exc:
            row["error"] = api.clean(exc)
            continue
        if extract:
            try:
                frames.append(media.last_frame(path))
            except (ValueError, OSError, av.error.FFmpegError):
                row["error"] = "Could not decode the last frame."
    # Never let a shorter list silently shift the downstream shot mapping.
    if len(frames) != len(videos):
        frames = []
    text = json.dumps(rows, indent=2)
    ui = {"crynux": [text]}
    if last_poll is not None:
        ui["last_poll"] = [last_poll]
    return {"ui": ui, "result": (videos, frames, positions, text)}
