"""Models that make pictures, videos and sounds, through diffusers."""

import inspect
import os

import torch
from diffusers import AutoPipelineForImage2Image, DiffusionPipeline, PipelineQuantizationConfig

from . import media
from .fit import WORKING, Place, free, half, size, spare, weigh
from .wire import Fault

# What it makes, by what Hugging Face calls it. `../asked.ts` has the same names.
MAKES = {
    "text-to-image": "image",
    "image-to-image": "image",
    "image-text-to-image": "image",
    "text-to-video": "video",
    "image-to-video": "video",
    "image-text-to-video": "video",
    "text-to-audio": "audio",
}
# Frames a second, for a pipeline that does not say.
RATE = 16
# What painting takes besides the largest of its parts, at the most: a picture being decoded is large.
PAINTING = 1.6e9


class Painter:
    def __init__(self, path, task, code, room):
        if task not in MAKES:
            raise Fault("unknown", f"how to ask a diffusers model for {task or 'a task it does not name'} is not known here")
        self.task, self.makes = task, MAKES[task]
        parts = weigh(path)
        whole, largest = (fold(count for count, _ in parts.values()) * 2 for fold in (sum, max))
        kind = max(parts.values())[1]
        card = free(room)
        if card is None:
            raise Fault("fit", "making pictures, videos and sounds takes a graphics card, and there is none it can use")
        halved = any(".fp16." in file for _, _, files in os.walk(path) for file in files)
        how = {"dtype": half(kind), "trust_remote_code": code, **({"variant": "fp16"} if halved else {})}
        painting = min(PAINTING, WORKING / 4 + whole)
        left = card - painting
        self.place = Place("cuda", how["dtype"], False, None)
        if whole > left:
            squeeze = largest > left
            if squeeze and largest * 0.33 > left:
                raise Fault("fit", f"its largest part needs {size(largest * 0.33 + painting)} of graphics memory even at four bits, and {size(card)} is free")
            needs = whole * (0.33 if squeeze else 1)
            if needs + WORKING > spare():
                raise Fault("fit", f"it is {size(whole)} in all, which neither the graphics card ({size(card)} free) nor this machine's own memory ({size(spare())} free) can hold")
            self.place.note = "its parts take turns on the graphics card" + (", squeezed to four bits" if squeeze else "") + ", to fit"
            if squeeze:
                big = [name for name, (count, _) in parts.items() if count * 2 > left / 2 and "vae" not in name]
                how["quantization_config"] = PipelineQuantizationConfig(quant_backend="bitsandbytes_4bit", quant_kwargs={"load_in_4bit": True, "bnb_4bit_quant_type": "nf4", "bnb_4bit_compute_dtype": how["dtype"]}, components_to_quantize=big)
        self.pipe = DiffusionPipeline.from_pretrained(path, **how)
        if self.makes == "image" and task != "text-to-image" and "image" not in inspect.signature(self.pipe.__call__).parameters:
            self.pipe = AutoPipelineForImage2Image.from_pipe(self.pipe)
        if self.place.note:
            self.pipe.enable_model_cpu_offload()
        else:
            self.pipe.to("cuda")
        vae = getattr(self.pipe, "vae", None)
        if hasattr(vae, "enable_tiling"):
            vae.enable_tiling()
        self.pipe.set_progress_bar_config(disable=True)
        self.bytes = torch.cuda.memory_reserved() if not self.place.note else int(min(whole, left))

    def ask(self, request, say, stop):
        said, settings = request["input"], request["settings"]
        if said["raw"] is not None:
            raise Fault("input", "it takes words and a picture, and not JSON of its own")
        takes = inspect.signature(self.pipe.__call__).parameters
        given = {}
        if "prompt" in takes:
            given["prompt"] = said["words"]
        if self.task.startswith("image"):
            given["image"] = media.picture(media.first(said, "image"))
        # Only what was asked for. A model made to paint in four steps is ruined by twenty.
        if settings.get("steps") is not None and "num_inference_steps" in takes:
            given["num_inference_steps"] = int(settings["steps"])
        if settings.get("guidance") is not None and "guidance_scale" in takes:
            given["guidance_scale"] = float(settings["guidance"])

        def step(pipe, index, _, kept):
            # Most pipelines look at this between steps. One that does not goes on, to an end nobody is waiting for.
            pipe._interrupt = stop.is_set()
            say({"type": "note", "note": f"Step {index + 1} of {pipe.num_timesteps}"})
            return kept

        if "callback_on_step_end" in takes:
            given["callback_on_step_end"] = step
        made = self.pipe(**given)
        if stop.is_set():
            return None
        if self.makes == "image":
            return {"kind": "image", "uri": media.png(made.images[0])}
        if self.makes == "video":
            return media.webm(made.frames[0], takes["frame_rate"].default if "frame_rate" in takes else RATE)
        return media.wav(made.audios[0].float().cpu().numpy() if torch.is_tensor(made.audios[0]) else made.audios[0], self.sampling())

    def sampling(self):
        for name in ("vocoder", "vae"):
            config = getattr(getattr(self.pipe, name, None), "config", None)
            for key in ("sampling_rate", "sample_rate"):
                if getattr(config, key, None):
                    return getattr(config, key)
        raise Fault("run", "it made a sound, and does not say how fast to play it")
