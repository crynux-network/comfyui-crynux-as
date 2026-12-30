"""Pure list expansion and the mapping from video inputs to AS task parameters."""

import json
import math
import re
from collections import Counter

from . import media

MODES = {
    "t2v": "Text to Video",
    "i2v": "Image to Video",
    "flf2v": "First Last Frame to Video",
    "keyframes": "Keyframes to Video",
    "r2v": "Reference to Video",
    "v2v": "Video to Video",
    "animate": "Character Animation",
    "a2v": "Audio to Video",
}
CONFIG = ("width", "height", "num_frames", "fps", "steps", "seed", "guidance_scale")


def expand(inputs, mode):
    values = {k: v for k, v in inputs.items() if v is not None}
    if any(len(v) == 0 for v in values.values()):
        raise ValueError("Empty list. No tasks submitted.")
    if mode == "i2v" and values.get("one_task_per_image", [False])[0]:
        values["image"] = [i.unsqueeze(0) for group in values["image"] for i in group]
    size = max(map(len, values.values()))
    if not 1 <= size <= 100:
        raise ValueError("Submit 1 to 100 items at a time.")
    for name, items in values.items():
        if len(items) not in (1, size):
            raise ValueError(f"{name}: expected 1 or {size} items, got {len(items)}.")
    return [{k: v[0] if len(v) == 1 else v[i] for k, v in values.items()} for i in range(size)]


def references(v):
    refs = []
    slots = {
        int(m[1]) for field in v
        if (m := re.fullmatch(r"ref_(?:image|video|audio)_([1-9][0-9]*)(?:_frames)?", field))
    }
    for i in sorted(slots):
        group = []
        img = v.get(f"ref_image_{i}")
        if img is not None:
            group.extend({"type": "image", "data": media.image(frame.unsqueeze(0))} for frame in img)
        video = media.video_input(v, f"ref_video_{i}", False)
        if video is not None:
            group.append({"type": "video", "data": media.video(video)})
        sound = v.get(f"ref_audio_{i}")
        if sound is not None:
            group.append({"type": "audio", "data": media.audio(sound)})
        if len(set(item["type"] for item in group)) > 1:
            raise ValueError(f"Reference {i}: use one media type per slot.")
        refs.extend(group)
    return refs


def adapt(mode, v, name):
    args = {}
    if mode in ("i2v", "flf2v", "animate", "a2v"):
        args["image"] = media.image(v["image"])
    if mode == "flf2v":
        args["last_image"] = media.image(v["last_image"])
    if mode == "a2v":
        args["audio"] = media.audio(v["audio"])
    if mode == "keyframes":
        frames = {}
        for field, image in v.items():
            match = re.fullmatch(r"keyframe_([1-9][0-9]*)", field)
            if not match or image is None:
                continue
            i = match[1]
            pos = v.get(f"frame_index_{i}", int(i) - 1)
            strength = v.get(f"frame_strength_{i}", 1.0)
            if type(pos) is not int or pos in frames or not 0 <= pos < v["num_frames"]:
                raise ValueError("Keyframes need distinct indices within the clip.")
            if type(strength) not in (int, float) or not 0 <= strength <= 1:
                raise ValueError(f"Keyframe {i} strength must be between 0 and 1.")
            frames[pos] = {
                "image": media.image(image),
                "frame_index": pos,
                "strength": strength,
            }
        if not frames:
            raise ValueError("Connect at least one keyframe.")
        args["keyframes"] = [frames[p] for p in sorted(frames)]
    if mode in ("r2v", "v2v"):
        refs = references(v)
        counts = Counter(item["type"] for item in refs)
        if mode == "r2v" and not (counts["image"] or counts["video"]):
            raise ValueError("Connect at least one visual reference.")
        if "vace" in name and (counts["audio"] or counts["video"]):
            raise ValueError("VACE accepts image references only.")
        if name == "minimaxai/minimax-h3" and (
            len(refs) > 12 or counts["image"] > 9 or counts["video"] > 3 or counts["audio"] > 3
        ):
            raise ValueError(
                "MiniMax H3: at most 9 images, 3 videos, 3 audio clips and 12 references total."
            )
        if refs:
            args["references"] = refs
    if mode == "v2v":
        clip = media.video_input(v, "video")
        args["video"] = media.video(clip)
        mask = media.mask_input(v, clip)
        if mask is not None:
            args["mask_video"] = media.video(mask)
        if re.fullmatch(r"wan-ai/wan2\.1-t2v-(1\.3b|14b)-diffusers", name):
            if mask is not None or refs:
                raise ValueError("Select VACE for masks or references.")
            if v.get("strength", -1) >= 0:
                args["strength"] = v["strength"]
        if re.fullmatch(r"wan-ai/wan2\.1-vace-(1\.3b|14b)-diffusers", name):
            if v.get("conditioning_scale", -1) >= 0:
                args["conditioning_scale"] = v["conditioning_scale"]
    if mode == "animate":
        animation = {"mode": v["action"]}
        driving = media.video_input(v, "driving", False)
        if driving is not None:
            if any(v.get(k) is not None for k in ("pose", "face", "pose_frames", "face_frames")):
                raise ValueError("Choose driving video or pose and face, not both.")
            args["video"] = media.video(driving)
        else:
            for part in ("pose", "face"):
                animation[part + "_video"] = media.video(media.video_input(v, part))
        if v["action"] == "replace":
            bg = media.video_input(v, "background")
            animation["background_video"] = media.video(bg)
            args["mask_video"] = media.video(media.mask_input(v, bg, True))
        args["animate"] = animation
    return args


def build(mode, v, row, timeout):
    if not row or mode not in row.get("generation_modes", ()):
        raise ValueError(
            "This model is unavailable for this mode. Click Change to select another model."
        )
    name = row["id"].lower()
    fps = v.get("fps")
    if type(fps) not in (int, float) or not 0 < fps <= 120:
        raise ValueError("FPS must be greater than 0 and at most 120.")
    guidance = v.get("guidance_scale")
    if guidance not in (None, -1) and (
        type(guidance) not in (int, float) or not math.isfinite(guidance) or guidance < 0
    ):
        raise ValueError("Guidance scale must be non-negative or -1 for the model default.")
    for field, minimum, maximum in [
        ("width", 1, 4096),
        ("height", 1, 4096),
        ("num_frames", 1, 1025),
        ("seed", 0, 2147483647),
        ("steps", 1, 100),
        ("strength", 0, 1),
        ("conditioning_scale", 0, 2),
    ]:
        val = v.get(field)
        if field in ("strength", "conditioning_scale") and val in (None, -1):
            continue
        if not isinstance(val, (int, float)) or not minimum <= val <= maximum:
            raise ValueError(f"{field} must be between {minimum} and {maximum}.")
        if field in ("width", "height", "num_frames", "steps", "seed") and type(val) is not int:
            raise ValueError(f"{field} must be an integer.")
    config = {k: v[k] for k in CONFIG if k in v and v[k] is not None}
    if guidance == -1:
        config.pop("guidance_scale", None)
    args = dict(base_model={"name": name}, task_config=config, dtype=row["dtype"])
    for field in ("prompt", "negative_prompt"):
        if v.get(field, "").strip():
            args[field] = v[field].strip()
    if mode == "t2v" and "prompt" not in args:
        raise ValueError("Enter a text prompt.")
    for field in ("quantization_config", "components"):
        if row.get(field) is not None:
            args[field] = row[field]
    loras = list(row.get("loras") or [])
    for adapter in v.get("lora", ()):
        if any(
            adapter["model"].lower() == a["model"].lower()
            and adapter.get("weight_file_name", "") == a.get("weight_file_name", "")
            and adapter["target"] == a.get("target", "auto")
            for a in loras
        ):
            raise ValueError("This LoRA is already included. Remove the duplicate adapter.")
        loras.append(adapter)
    args["loras"] = loras
    args.update(adapt(mode, v, name))
    req = {
        "task_type": 3,
        "min_vram": row["min_vram"],
        "task_args": json.dumps(args, allow_nan=False, separators=(",", ":"), sort_keys=True),
    }
    if timeout is not None:
        req["queue_timeout"] = timeout
    return req
