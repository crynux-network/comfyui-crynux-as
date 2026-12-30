import json
import re

from .client import APIError, current
from .jobs import collect, combine, notify, resume_groups, submit
from .tasks import MODES


def number(kind, default, lo, hi=None):
    options = {"default": default, "min": lo, "step": 1 if kind == "INT" else 0.01}
    if hi is not None:
        options["max"] = hi
    return kind, options


def integer(default, lo, hi=None):
    return number("INT", default, lo, hi)


def scalar(default, lo, hi=None):
    return number("FLOAT", default, lo, hi)


def clip_inputs(name):
    return {name: ("VIDEO",), name + "_frames": ("IMAGE",), name + "_fps": scalar(0, 0)}


class NumberedInputs(dict):
    """Use the first slot as the schema for all slots added by the editor."""

    pattern = re.compile(r"([a-z_]+_)([1-9][0-9]*)((?:_frames|_fps)?)")

    def __contains__(self, name):
        match = self.pattern.fullmatch(name)
        return super().__contains__(name) or bool(
            match and super().__contains__(match[1] + "1" + match[3])
        )

    def __missing__(self, name):
        match = self.pattern.fullmatch(name)
        if not match or name not in self:
            raise KeyError(name)
        return self[match[1] + "1" + match[3]]


def schema(mode):
    base = {
        "model": ("STRING", {"default": "", "placeholder": "Select a Crynux AS model"}),
        "prompt": ("STRING", {"multiline": True, "default": ""}),
        "width": integer(832, 1, 4096),
        "height": integer(480, 1, 4096),
        "num_frames": integer(49, 1, 1025),
        "fps": scalar(24, 0, 120),
        "steps": integer(20, 1, 100),
        "seed": ("INT", {"default": 0, "min": 0, "max": 2147483647, "control_after_generate": True}),
    }
    other = {
        "lora": ("CRYNUX_LORA",),
        "negative_prompt": ("STRING", {"default": ""}),
        "guidance_scale": scalar(-1, -1),
        "estimate_only": ("BOOLEAN", {"default": False}),
    }
    if mode in ("i2v", "flf2v", "a2v", "animate"):
        base["image"] = ("IMAGE",)
    if mode == "i2v":
        other["one_task_per_image"] = (
            "BOOLEAN",
            {
                "default": False,
                "tooltip": "Create one video task per input image.",
            },
        )
    if mode == "flf2v":
        base["last_image"] = ("IMAGE",)
    if mode == "a2v":
        base["audio"] = ("AUDIO",)
    if mode == "keyframes":
        other = NumberedInputs(
            other, keyframe_1=("IMAGE",), frame_index_1=integer(0, 0, 1024),
            frame_strength_1=scalar(1, 0, 1),
        )
    if mode == "v2v":
        other.update(clip_inputs("video"))
        other.update(strength=scalar(-1, -1, 1), conditioning_scale=scalar(-1, -1, 2))
    if mode == "animate":
        base["action"] = (["animate", "replace"],)
        for name in ("driving", "pose", "face", "background"):
            other.update(clip_inputs(name))
    if mode in ("v2v", "animate"):
        other.update(
            mask=("MASK",),
            mask_video=("VIDEO",),
            invert_mask=("BOOLEAN", {"default": False}),
            repeat_mask=("BOOLEAN", {"default": False}),
        )
    if mode in ("v2v", "r2v"):
        other = NumberedInputs(other, ref_image_1=("IMAGE",))
        if mode == "r2v":
            other.update(clip_inputs("ref_video_1"))
            other["ref_audio_1"] = ("AUDIO",)
    return {
        "required": base,
        "optional": other,
        "hidden": {"uid": "UNIQUE_ID", "meta": "EXTRA_PNGINFO", "submit_id": ("STRING",)},
    }


class VideoTask:
    CATEGORY = "Crynux AS/Video"
    FUNCTION = "run"
    RETURN_TYPES = ("CRYNUX_TASKS", "STRING", "STRING")
    RETURN_NAMES = ("tasks", "task_ids", "status")
    INPUT_IS_LIST = True

    @classmethod
    def INPUT_TYPES(cls):
        return schema(cls.mode)

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan") if kwargs.get("estimate_only", [False])[0] else current().scope

    def run(self, uid, meta, submit_id=None, **inputs):
        estimate = inputs.pop("estimate_only", [False])[0]
        workflow = ((meta[0] or {}).get("workflow") or {}).get("id", "api")
        try:
            result = submit(
                self.mode, inputs, uid[0], workflow, estimate, submit_id[0] if submit_id else None
            )
        except APIError as exc:
            notify(uid[0], json.dumps({"request_error": exc.report()}))
            raise
        if estimate:
            text = json.dumps(result, indent=2)
            notify(uid[0], text)
            return {"ui": {"crynux": [text]}, "result": ({"scope": "", "items": []}, text, text)}
        ids = ", ".join(x["id"] for x in result["items"] if "id" in x)
        text = json.dumps(result["items"], indent=2)
        notify(uid[0], text)
        return {"ui": {"crynux": [text]}, "result": (result, ids, text)}


class LoRA:
    CATEGORY = "Crynux AS/Utils"
    FUNCTION = "stack"
    RETURN_TYPES = ("CRYNUX_LORA",)
    RETURN_NAMES = ("lora",)
    DESCRIPTION = "Connect this node to the video node’s lora input to apply the adapter."

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": ("STRING", {"default": ""}),
                "weight": scalar(1, 0.01, 1),
                "target": (["auto", "transformer", "transformer_2", "transformer_ref", "both"],),
                "enabled": ("BOOLEAN", {"default": True}),
            },
            "optional": {
                "previous": ("CRYNUX_LORA",),
                "revision": ("STRING", {"default": ""}),
                "weight_file_name": ("STRING", {"default": ""}),
            },
        }

    def stack(self, model, weight, target, enabled, previous=(), revision="", weight_file_name=""):
        items = list(previous)
        if enabled:
            if not re.fullmatch(r"[\w.-]+/[\w.-]+", model.strip()) or ".." in model:
                raise ValueError("Use a Hugging Face owner/repository for LoRA.")
            if not 0.01 <= weight <= 1:
                raise ValueError("LoRA weight must be between 0.01 and 1.")
            item = dict(
                model=model.strip().lower(),
                weight=round(weight * 100),
                weight_file_name=weight_file_name.strip(),
                target=target,
            )
            if revision.strip():
                item["revision"] = revision.strip()
            items.append(item)
        return (items,)


class Collect:
    CATEGORY = "Crynux AS/Tasks"
    FUNCTION = "run"
    INPUT_IS_LIST = True
    OUTPUT_IS_LIST = (True, True, True, False)
    RETURN_TYPES = ("VIDEO", "IMAGE", "INT", "STRING")
    RETURN_NAMES = ("video", "last_frame", "position", "status")
    DESCRIPTION = "Click Collect to retrieve the latest videos submitted by the connected nodes and run downstream nodes."

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {"poll_seconds": integer(5, 1)},
            "optional": NumberedInputs(tasks_1=("CRYNUX_TASKS",)),
            "hidden": {"uid": "UNIQUE_ID", "graph": "PROMPT", "meta": "EXTRA_PNGINFO"},
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        return float("nan")

    def run(self, uid, graph, meta, poll_seconds, **inputs):
        api = current()
        workflow = ((meta[0] or {}).get("workflow") or {}).get("id", "api")
        ports = sorted(int(k[6:]) for k in inputs if re.fullmatch(r"tasks_[1-9][0-9]*", k))
        groups = [dict(x, port=i) for i in ports for x in inputs[f"tasks_{i}"]]
        sources = graph[0][str(uid[0])].get("_meta", {}).get("crynux_resume")
        if sources and not groups:
            groups = resume_groups(api, workflow, sources)
        rows = combine(api, groups)
        extract = any(
            isinstance(v, list) and v == [uid[0], 1]
            for node in graph[0].values()
            for v in node.get("inputs", {}).values()
        )
        return collect(api, rows, poll_seconds[0], uid[0], extract, workflow)


NODE_CLASS_MAPPINGS = {"CrynuxLoRA": LoRA, "CrynuxCollectResults": Collect}
NODE_DISPLAY_NAME_MAPPINGS = {
    "CrynuxLoRA": "Crynux AS LoRA",
    "CrynuxCollectResults": "Crynux AS Collect Results",
}
for mode, name in MODES.items():
    identifier = "Crynux" + mode.upper()
    NODE_CLASS_MAPPINGS[identifier] = type(identifier, (VideoTask,), {"mode": mode})
    NODE_DISPLAY_NAME_MAPPINGS[identifier] = "Crynux AS " + name
