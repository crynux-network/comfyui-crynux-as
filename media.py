"""Translate ComfyUI media into the video task schema without writing input files."""

import base64
import io
import math
import wave
from fractions import Fraction

import av
import numpy as np
import torch
from comfy_api.latest import InputImpl, Types
from PIL import Image


def encoded(mime, data):
    return f"data:{mime};base64," + base64.b64encode(data).decode("ascii")


def image(frames):
    if frames.ndim != 4 or len(frames) != 1:
        raise ValueError(
            "Expected one IMAGE. Use a list for multiple jobs or enable one task per image."
        )
    pixels = frames[0].detach().cpu().clamp(0, 1).mul(255).round().byte().numpy()
    buf = io.BytesIO()
    Image.fromarray(pixels).save(buf, format="PNG")
    return encoded("image/png", buf.getvalue())


def audio(clip):
    samples = clip["waveform"]
    if samples.ndim != 3 or len(samples) != 1 or samples.shape[1] < 1:
        raise ValueError("Expected one audio clip with at least one channel.")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as out:
        out.setnchannels(samples.shape[1])
        out.setsampwidth(2)
        out.setframerate(int(clip["sample_rate"]))
        out.writeframes(
            (samples[0].detach().cpu().T.clamp(-1, 1).numpy() * 32767).astype("<i2").tobytes()
        )
    return encoded("audio/wav", buf.getvalue())


def video_input(values, name, required=True):
    clip = values.get(name)
    frames = values.get(name + "_frames")
    if frames is not None:
        if clip is not None:
            raise ValueError(f"Connect either {name} or {name}_frames.")
        fps = values.get(name + "_fps", 0)
        if not math.isfinite(fps) or fps <= 0 or not len(frames):
            raise ValueError(f"Supply a positive source FPS for {name}_frames.")
        clip = InputImpl.VideoFromComponents(
            Types.VideoComponents(images=frames, frame_rate=Fraction(str(fps)))
        )
    if clip is None and required:
        raise ValueError(f"Connect {name} or its frames and FPS.")
    return clip


def video(clip):
    buf = io.BytesIO()
    clip.save_to(buf, format=Types.VideoContainer.MP4, codec=Types.VideoCodec.H264)
    return encoded("video/mp4", buf.getvalue())


def mask_input(values, source, required=False):
    mask = values.get("mask")
    clip = values.get("mask_video")
    if mask is None and clip is None:
        if required:
            raise ValueError("Replacement requires a mask.")
        return None
    if clip is not None:
        if mask is not None:
            raise ValueError("Choose MASK or mask_video.")
        if abs(float(clip.get_frame_rate()) - float(source.get_frame_rate())) > 0.01:
            raise ValueError("Mask and source frame rates must match.")
        mask = clip.get_components().images[:, :, :, :3].mean(dim=-1)
    if mask.ndim == 2:
        mask = mask.unsqueeze(0)
    count = source.get_frame_count()
    if len(mask) == 1 and count > 1 and values.get("repeat_mask"):
        mask = mask.expand(count, -1, -1)
    if len(mask) != count or tuple(mask.shape[1:][::-1]) != tuple(source.get_dimensions()):
        raise ValueError("Match mask dimensions and frame count, or enable repeat_mask for one mask.")
    if values.get("invert_mask"):
        mask = 1 - mask
    frames = mask.clamp(0, 1).unsqueeze(-1).expand(-1, -1, -1, 3).contiguous()
    return InputImpl.VideoFromComponents(
        Types.VideoComponents(images=frames, frame_rate=source.get_frame_rate())
    )


def preview_mask(data):
    """First frame of the actual encoded mask for the interactive estimate."""
    with av.open(io.BytesIO(base64.b64decode(data.split(",", 1)[1]))) as container:
        frame = next(container.decode(video=0)).to_image()
        frame.thumbnail((400, 240))
        buf = io.BytesIO()
        frame.save(buf, format="PNG")
        return encoded("image/png", buf.getvalue())


def last_frame(path):
    with av.open(str(path)) as container:
        frame = None
        for frame in container.decode(video=0):
            pass
        if frame is None:
            raise ValueError("Video has no decodable frames.")
        rgb = np.array(frame.to_image().convert("RGB"), copy=True)
        return torch.from_numpy(rgb).float().div_(255).unsqueeze(0)
