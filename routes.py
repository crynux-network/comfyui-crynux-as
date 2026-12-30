"""Loopback-only UI endpoints. Return the saved Base URL but never the API key."""

import asyncio
import ipaddress
from concurrent.futures import ThreadPoolExecutor
from urllib.parse import urlsplit

from aiohttp import web
from server import PromptServer

from .client import LOCAL, Client, connection, current, require_private, set_connection
from .jobs import watch_collection
from .tasks import build


def available_credits(api):
    # Project keys expose spendable Credits via the non-billable estimate endpoint.
    # Never include the user's prompt or media in a settings check.
    rows = [row for row in api.catalog().values() if "t2v" in row["generation_modes"]]
    if not rows:
        return None
    row = min(rows, key=lambda r: r["min_vram"])
    settings = dict(prompt="A calm lake", width=832, height=480, num_frames=49, fps=24, steps=20, seed=0)
    data = api.call("/inference_tasks/estimate", build("t2v", settings, row, None))
    credits = str(data.get("available_credits", ""))
    return credits if credits.isdecimal() else None


def read_settings(api):
    with ThreadPoolExecutor(max_workers=2) as pool:
        hints_request = pool.submit(api.call, "/cost_level/hints")
        balance_request = pool.submit(available_credits, api)
        price = api.call("/cost_level")
        try:
            hints = hints_request.result()
        except (RuntimeError, ValueError):
            hints = None
        try:
            balance = balance_request.result()
        except (RuntimeError, ValueError):
            balance = None
    return {
        "connected": True,
        "origin": urlsplit(api.url).netloc,
        "scope": api.scope,
        "timeout": api.timeout(),
        "balance": balance,
        "price": price,
        "hints": hints,
    }


def handle(action, body):
    if action in ("test", "save", "settings"):
        replacing = bool(body.get("url") or body.get("key"))
        if action == "settings":
            saved = connection()
            if body.get("local_only"):
                return {"url": saved.get("url", ""), "has_key": bool(saved.get("key"))}
            if not saved.get("key"):
                return {"connected": False}
        api = Client(body.get("url", ""), body.get("key", "")) if replacing else current()
        if action != "save":
            return read_settings(api)
        changes = body.get("changes", {})
        allowed = {
            "cost_level_mode",
            "priority_gwei",
            "auto_queue_position",
            "auto_max_credits_per_task",
        }
        if not isinstance(changes, dict) or not changes.keys() <= allowed:
            raise ValueError("Invalid Cost Level changes.")
        if (changes or not replacing or body.get("scope")) and body.get("scope") != api.scope:
            raise ValueError("Connection changed. Test the connection again.")
        seconds = body.get("seconds")
        if seconds is not None and (type(seconds) is not int or not 0 < seconds < 2**53):
            raise ValueError("Enter a positive queue timeout in minutes.")
        if replacing or changes:
            price = api.call("/cost_level")
            if changes and price != body.get("original"):
                raise ValueError("Cost Level changed elsewhere. Reopen settings to review it.")
        if changes:
            api.call("/cost_level", changes, method="PUT")
        if "seconds" in body:
            api.put("queue_timeout", seconds)
        if replacing:
            set_connection(body["url"], body["key"])
        return {"ok": True}
    api = current()
    if action == "collection":
        return watch_collection(api.scope, str(body["workflow"]), str(body["node"]), body.get("client_id"))
    if action == "catalog":
        return [
            {
                "key": key,
                "id": row["id"],
                "vram": row["min_vram"],
                "modes": row["generation_modes"],
                "quantization_config": row.get("quantization_config"),
            }
            for key, row in api.catalog().items()
        ]
    raise ValueError("Unknown operation.")


@PromptServer.instance.routes.post("/crynux/{action}")
async def settings(request):
    origin = request.headers.get("Origin")
    if (
        not ipaddress.ip_address(request.remote).is_loopback
        or request.url.host not in LOCAL
        or (origin and urlsplit(origin).netloc != request.host)
        or request.headers.get("X-Crynux-UI") != "1"
    ):
        raise web.HTTPForbidden()
    try:
        require_private()
        data = await request.json()
        result = await asyncio.to_thread(handle, request.match_info["action"], data)
        return web.json_response(result, headers={"Cache-Control": "no-store"})
    except (ValueError, RuntimeError) as exc:
        return web.json_response({"error": str(exc)}, status=400)
    except Exception:
        return web.json_response({"error": "Invalid request or AS response."}, status=400)
