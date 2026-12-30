# Crynux AS Nodes for ComfyUI

The Crynux AS custom nodes bring [Crynux AI Services (AS)](https://crynux-as.xyz) into your existing ComfyUI workflows. With Crynux AS, you can generate videos and images and run large language models (LLMs) in the cloud without a local GPU or model downloads.

Crynux AS supports all major open-source models on Hugging Face and commercial models from Google, OpenAI, and Anthropic. You also get access to a wide range of community-created quantized versions, custom variants, and LoRA adapters for open-source models.

Crynux AS makes video generation, image generation, and LLM inference **nearly free**, even with commercial models. **You get enough free Credits to start generating videos and images as soon as you [sign up](https://crynux-as.xyz).** All you need is an Ethereum-compatible wallet, and it can be empty.

## Features

### Video generation

- **Multiple video generation modes.** Crynux AS supports all major video generation modes, including text to video (T2V), image to video (I2V), first and last frames to video (FLF2V), and reference to video (R2V).
- **Use your favorite ComfyUI nodes.** Feed frames from VideoHelperSuite into **Video to Video** and set the source FPS. Connect **Collect Results** directly to **Save Video**, or use **Get Video Components** to send the frames to **RIFE VFI** for smoother motion.
- **Generate videos in parallel.** Send a [list of prompts](example_workflows/10%20Prompt%20batch.json) or a batch of images to a single ComfyUI node. The Crynux Network can run your tasks in parallel across multiple GPUs.
- **Mix LoRAs.** Combine adapters and adjust each one's strength to shape the look of your video.

## Get started

1. Install **Crynux AS** through **ComfyUI Manager** or [install from source](#install-from-source).
2. Sign in to [Crynux AS](https://crynux-as.xyz) and copy the **API Base URL** and **API Key** from your project.
3. In ComfyUI, open **Settings → Crynux AS** and paste both values.
4. Click **Test**, then **Save**.

## First workflow

1. Open the [Text to Video example](example_workflows/01%20Text%20to%20video.json) in ComfyUI.
2. On **Crynux AS Text to Video**, click **Change** and choose a model.
3. Use the example prompt or write your own.
4. Click **Run** to generate and save your video.

## Nodes

Search for **Crynux AS** in the ComfyUI node library. Connect the `tasks` output of one or more video generation nodes to **Collect Results** to get your videos.

| Node | What it does |
| --- | --- |
| Text to Video | Generate a clip from a written description. |
| Image to Video | Animate a still image or create a separate clip for each image in a batch. |
| First Last Frame to Video | Generate a transition between two images you choose. |
| Keyframes to Video | Place images at specific frames and adjust how strongly each guides the shot. |
| Reference to Video | Guide a new clip with reference images, videos, or audio. Include at least one image or video. |
| Video to Video | Transform an existing clip or frame sequence. Use a mask to edit selected areas with a compatible model. |
| Character Animation | Transfer a performance to a character image or replace a character in a video. |
| Audio to Video | Animate an image using an audio track. |
| LoRA | Chain adapters and set their individual strengths before connecting them to a generation node. |
| Collect Results | Gather clips from one or more generation nodes and pass videos, last frames, and task reports to downstream nodes. |

## Example workflows

| Workflow | What you can do |
| --- | --- |
| [Text to video](example_workflows/01%20Text%20to%20video.json) | Generate and save a video from a single prompt. |
| [Submit only](example_workflows/02%20Submit%20only.json) | Submit a task and see its ID without waiting for the video. |
| [Submit and continue](example_workflows/03%20Submit%20and%20continue.json) | Click **Submit** now, then **Collect** later to download and save the video. |
| [Image batch](example_workflows/04%20Image%20batch.json) | Animate two images in parallel and save a separate clip for each. |
| [Continue from last frame](example_workflows/05%20Continue%20from%20last%20frame.json) | Use the last frame of the first clip to start the next shot. |
| [First and last frames](example_workflows/06%20First%20and%20last%20frames.json) | Use the same portrait for both frames to make the subject turn 360° and return to the starting pose. |
| [Collect multiple branches](example_workflows/07%20Collect%20multiple%20branches.json) | Save clips from Text to Video and Image to Video through one **Collect Results** node. |
| [Frames and mask](example_workflows/08%20Frames%20and%20mask.json) | Use a VACE model to animate a sequence of frames with a mask. |
| [Optional LoRA](example_workflows/09%20Optional%20LoRA.json) | Add a LoRA to Text to Video, enable it, and adjust its strength. |
| [Prompt batch](example_workflows/10%20Prompt%20batch.json) | Enter one prompt per line to generate multiple clips in parallel. |

## Install from source

Run this command from your ComfyUI folder, then restart ComfyUI.

```sh
git clone https://github.com/crynux-network/comfyui-crynux-as.git custom_nodes/comfyui-crynux-as
```

---

Licensed under Apache-2.0.
