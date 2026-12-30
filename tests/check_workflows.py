"""Exercise real ComfyUI execution against tests/mock_as.py only."""

import json
import time
import uuid

import requests

base = "http://127.0.0.1:8192/api"


def post(path, **data):
    return requests.post(base + path, json=data, headers={"X-Crynux-UI": "1"}, timeout=15).json()


def log(endpoint="test-log"):
    return requests.get(
        f"http://127.0.0.1:8193/api/fixture/v1/{endpoint}",
        headers={"Authorization": "Bearer fixture-key"},
        timeout=5,
    ).json()


def node(c, **kwargs):
    return dict(class_type=c, inputs=kwargs)


workflow = str(uuid.uuid4())


def run(graph, error=None):
    data = post("/prompt", prompt=graph, extra_data={"extra_pnginfo": {"workflow": {"id": workflow}}})
    assert "prompt_id" in data, str(data)[:500]
    pid = data["prompt_id"]
    for _ in range(500):
        h = requests.get(base + "/history/" + pid, timeout=5).json().get(pid)
        if h:
            if error:
                assert any(
                    error in v.get("exception_message", "") for k, v in h["status"]["messages"]
                ), str(h["status"])[-600:]
                return
            assert h["status"]["status_str"] == "success", [
                (v.get("exception_message"), v.get("traceback", [])[-2:])
                for k, v in h["status"]["messages"]
                if k == "execution_error"
            ]
            return h["outputs"]
        time.sleep(0.1)
    raise TimeoutError(pid)


rows = post("/crynux/catalog")
assert rows[0]["id"] == "fixture/video"
settings = post("/crynux/settings")
assert settings["origin"] == "127.0.0.1:8193"
assert post("/crynux/settings", local_only=True) == {
    "url": "http://127.0.0.1:8193/api/fixture/v1",
    "has_key": True,
}
assert "key" not in settings and "fixture-key" not in json.dumps(settings)
scope = settings["scope"]
assert "error" in post("/crynux/save", scope=scope, seconds=-1)
assert "error" in post("/crynux/save", scope="wrong", seconds=60)
tested = post("/crynux/test")
assert tested["price"] == settings["price"]
assert tested["balance"] == settings["balance"] == "100"
assert "error" in post("/crynux/test", url="http://127.0.0.1:8193/api/fixture/v1", key="wrong-key")
assert post(
    "/crynux/save",
    scope=scope,
    seconds=43200,
    original=settings["price"],
    changes={"priority_gwei": "3000"},
)["ok"]
assert post("/crynux/settings")["price"]["priority_gwei"] == "3000"


def task(mode, **inputs):
    defaults = dict(
        model=rows[0]["key"],
        prompt="A quiet lake",
        width=832,
        height=480,
        num_frames=49,
        fps=24.0,
        steps=20,
        seed=71,
    )
    return node("Crynux" + mode, **(defaults | inputs))


image = ["2", 0]
frames = ["1", 0]
video = ["3", 0]
audio = ["4", 0]
mask = ["5", 0]


def collect(count):
    return node(
        "CrynuxCollectResults",
        poll_seconds=1,
        **{"tasks_" + str(i + 1): [str(10 + i), 0] for i in range(count)},
    )


g = {
    "1": node("EmptyImage", width=64, height=64, color=123456, batch_size=5),
    "2": node("ImageFromBatch", image=frames, batch_index=0, length=1),
    "3": node("CreateVideo", images=frames, fps=8.0),
    "4": node("EmptyAudio", duration=0.3, sample_rate=16000, channels=1),
    "5": node("SolidMask", width=64, height=64, value=1.0),
    "6": node("CrynuxLoRA", model="fixture/one", weight=0.5, target="auto", enabled=True),
    "7": node(
        "CrynuxLoRA",
        model="fixture/two",
        weight=0.6,
        target="transformer",
        enabled=True,
        previous=["6", 0],
    ),
    "10": task("T2V", lora=["7", 0]),
    "11": task("I2V", image=frames, one_task_per_image=True),
    "12": task("FLF2V", image=image, last_image=image),
    "13": task("KEYFRAMES", keyframe_1=image, frame_index_1=1, frame_strength_1=0.9),
    "14": task("R2V", ref_image_1=image, ref_video_2=video, ref_audio_3=audio),
    "15": task(
        "V2V",
        model=rows[1]["key"],
        video_frames=frames,
        video_fps=8.0,
        mask=mask,
        invert_mask=True,
        repeat_mask=True,
        conditioning_scale=0.7,
    ),
    "16": task(
        "ANIMATE",
        image=image,
        action="replace",
        pose_frames=frames,
        pose_fps=8.0,
        face=video,
        background=video,
        mask=mask,
        repeat_mask=True,
    ),
    "17": task("A2V", audio=audio, image=image),
    "30": collect(8),
    "31": node("PreviewAny", source=["30", 3]),
}
start = len(log())
result = run(g)
assert result["30"]["last_poll"][0] > 0
items = json.loads(result["30"]["crynux"][0])
assert len(items) == 12 and all(r["phase"] == "success" for r in items)
orders = log()[start:]
assert len(orders) == 12 and all(r["queue"] == 43200 for r in orders)
assert any(len(r["target"]) == 2 for r in orders)
reads = log("test-reads")
replay = run(g)
assert "last_poll" not in replay["30"]
assert log("test-reads") == reads
assert all(r["cached"] for r in json.loads(replay["30"]["crynux"][0]))
assert len(log()) == start + 12
mixed_cache = {**g, "17": task("A2V", audio=audio, image=image, seed=72)}
mixed_rows = json.loads(run(mixed_cache)["30"]["crynux"][0])
fresh_id = int(mixed_rows[-1]["id"])
assert log("test-reads")[len(reads) :] == [["status", [fresh_id]], ["download", fresh_id]]
assert [r["id"] for r in mixed_rows[:-1]] == [r["id"] for r in items[:-1]]
print("Cached replay and mixed cache lookup passed")
print("All modes, ordered collection and replay passed")


def submit_graph(n):
    return {"10": n, "31": node("PreviewAny", source=["10", 1])}


keyframes = {}
for i in range(1, 18):
    keyframes[f"keyframe_{i}"] = image
    keyframes[f"frame_index_{i}"] = 17 - i
    keyframes[f"frame_strength_{i}"] = i / 20
keyframe_graph = {"1": g["1"], "2": g["2"], **submit_graph(task("KEYFRAMES", **keyframes))}
run(keyframe_graph)
assert log()[-1]["keyframes"] == [[17 - i, i / 20] for i in range(17, 0, -1)]
keyframe_graph["10"]["inputs"]["frame_index_17"] = 1
run(keyframe_graph, "distinct indices")
print("Dynamic keyframe slots and duplicate index validation passed")

refs = {f"ref_image_{i}": image for i in range(1, 14)}
refs.update(ref_video_14_frames=frames, ref_video_14_fps=144.0, ref_audio_15=audio)
reference_task = task("R2V", fps=0.005, guidance_scale=75.0, **refs)
run({"1": g["1"], "2": g["2"], "4": g["4"], **submit_graph(reference_task)})
entry = log()[-1]
assert entry["references"] == ["image"] * 13 + ["video", "audio"]
assert entry["config"]["fps"] == 0.005 and entry["config"]["guidance_scale"] == 75

wide = collect(0)
wide["inputs"].update(poll_seconds=90, **{f"tasks_{i}": ["10", 0] for i in range(1, 102)})
outputs = run({"10": task("T2V", seed=321), "30": wide, "31": g["31"]})
assert [r["port"] for r in json.loads(outputs["30"]["crynux"][0])] == list(range(1, 102))
print("Dynamic reference and task inputs passed")


start = len(log())
run(submit_graph(task("T2V", estimate_only=True)))
run(submit_graph(task("T2V", seed=25)), "Quote changed")
assert len(log()) == start
run(submit_graph(task("T2V")))
assert len(log()) == start + 1
cold = run(submit_graph(task("T2V", prompt="not ready")) | {"30": collect(1), "31": g["31"]})
submitted = json.loads(cold["10"]["crynux"][0])[0]
assert submitted["submission_code"] == "model_not_ready" and "error" not in submitted
assert submitted["submission_note"].endswith("to use the downloaded model.")
assert json.loads(cold["30"]["crynux"][0])[0]["id"] == submitted["id"]
assert len(log()) == start + 2
lost = submit_graph(task("T2V", prompt="lost"))
run(lost, "unknown")
run(lost, "Unknown submission")
assert len(log()) == start + 3
print("Quote, model not ready and lost response passed")

start = len(log())
run(
    {**g, "31": node("PreviewAny", source=["15", 1]), "15": task("V2V", video=video, mask=mask)},
    "Match mask",
)
for n in [101, 100, 2]:
    batch = {
        "1": node("EmptyImage", width=16, height=16, color=123456, batch_size=n),
        **submit_graph(task("I2V", image=frames, one_task_per_image=True, seed=n)),
    }
    run(batch, "1 to 100" if n > 100 else None)
assert len(log()) == start + 102
assert post("/crynux/save", scope=scope, seconds=None)["ok"]
run(submit_graph(task("T2V", seed=217)))
assert log()[-1]["queue"] == 900
print("Mask validation, batch boundaries and default timeout passed")

start = len(log())
lookup = {"30": collect(0), "31": g["31"]}
lookup["30"]["_meta"] = {"crynux_resume": [[1, "10", "t2v"], [2, "10", "t2v"]]}
recovered = json.loads(run(lookup)["30"]["crynux"][0])
assert len(recovered) == 2 and recovered[0]["id"] == recovered[1]["id"]
lookup["30"]["_meta"]["crynux_resume"] = [[1, "999", "t2v"]]
run(lookup, "No submitted task")
assert len(log()) == start
print("Connected recovery without new orders passed")

mixed = {"30": collect(3), "31": g["31"]}
for i, count in enumerate((3, 5, 2)):
    mixed[str(i + 1)] = node("EmptyImage", width=16, height=16, color=123456, batch_size=count)
    mixed[str(i + 10)] = task(
        "I2V",
        image=[str(i + 1), 0],
        one_task_per_image=True,
        seed=i,
        prompt="partial" if i == 1 else "ok",
    )
results = run(mixed)
merged = json.loads(results["30"]["crynux"][0])
assert len(merged) == 10 and merged[4]["error"].startswith("Invalid task parameters: ")
assert merged[4]["error_code"] == "task_args_invalid"
assert [r["position"] for r in merged if r.get("id")] == [1, 2, 3, 4, 6, 7, 8, 9, 10]
print("Partial failure with reversed responses passed")

mixed["30"] = collect(2)
mixed["1"]["inputs"]["batch_size"] = 100
mixed["2"]["inputs"]["batch_size"] = 1
mixed["11"]["inputs"]["prompt"] = "ok"
results = run(mixed)
assert len(json.loads(results["30"]["crynux"][0])) == 101
print("101 IDs with chunked status passed")

start = len(log())
run(submit_graph(task("T2V", prompt="Seed test", seed=0)))
run(submit_graph(task("T2V", prompt="Seed test", seed=2147483647)))
assert [r["seed"] for r in log()[start:]] == [0, 2147483647]
print("Numeric seed boundaries passed")

start = len(log())
fixed = submit_graph(task("T2V", seed=42))
run(fixed)
run(fixed)
assert len(log()) == start + 1
for _ in range(2):
    fixed["10"]["inputs"]["submit_id"] = str(uuid.uuid4())
    response = run(fixed)
assert len(log()) == start + 3
latest = json.loads(response["10"]["crynux"][0])[0]["id"]
lookup["30"]["_meta"]["crynux_resume"] = [[1, "10", "t2v"]]
assert json.loads(run(lookup)["30"]["crynux"][0])[0]["id"] == latest
assert len(log()) == start + 3
print("Fixed seed Run, explicit Submit and latest receipt passed")

for prompts in (["bad args"], ["queue timeout", "execution timeout", "bad args"]):
    graph = {"30": collect(len(prompts)), "31": g["31"]}
    for index, prompt in enumerate(prompts):
        graph[str(10 + index)] = task("T2V", prompt=prompt)
    report = json.loads(run(graph)["30"]["crynux"][0])
    codes = ["queue_timeout", "execution_timeout", "task_args_invalid"]
    assert [row["error_code"] for row in report] == codes[-len(prompts):]
    assert "negative_prompt" in report[-1]["error"]
print("Single and batch AS failure reports passed")

failed_download = run({"10": task("T2V", prompt="download failure"), "30": collect(1), "31": g["31"]})
download = json.loads(failed_download["30"]["crynux"][0])[0]
assert download["error_code"] == "result_download_failed"
assert download["error"].startswith("We couldn't retrieve")
print("Download error report passed")

run(submit_graph(task("T2V", prompt="invalid")), "task_args_invalid")
estimate = run(submit_graph(task("T2V", prompt="invalid", estimate_only=True)))
rejected = json.loads(estimate["10"]["crynux"][0])["items"][0]
assert rejected["error_code"] == merged[4]["error_code"]
assert rejected["error"] == merged[4]["error"] == report[-1]["error"]
print("Single submit, estimate, batch and collection error parity passed")
