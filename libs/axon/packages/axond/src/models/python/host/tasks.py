"""Everything else transformers runs, by what Hugging Face calls it."""

import json

import numpy as np
import torch
from transformers import AutoModel, AutoProcessor, AutoTokenizer, pipeline

from . import media
from .fit import place, taken
from .plain import plain
from .wire import Fault

# The page hides what is under its own line, which can be moved after: this only keeps out the noise.
FAINTEST = 0.05
MOST_MASKS = 40


def shares(found):
    return {"kind": "shares", "shares": [{"name": one["label"], "share": one["score"]} for one in found]}


def labels(said):
    if not said["labels"]:
        raise Fault("input", "it takes the names of what to look for")
    return said["labels"]


def hears(pipe, said):
    rate = pipe.feature_extractor.sampling_rate
    return {"raw": media.sound(media.first(said, "audio"), rate), "sampling_rate": rate}


def transcribe(pipe, said, settings):
    sound = hears(pipe, said)
    # Whisper hears thirty seconds at once, and needs to be marking time to go on from there.
    long = {"return_timestamps": True} if pipe.type == "seq2seq_whisper" and len(sound["raw"]) > 30 * sound["sampling_rate"] else {}
    return {"kind": "text", "text": pipe(sound, **long)["text"].strip()}


def speak(pipe, said, settings):
    made = pipe(said["words"])
    return media.wav(made["audio"], made["sampling_rate"])


def depth(pipe, said, settings):
    far = pipe(media.picture(media.first(said, "image")))["predicted_depth"].squeeze().float()
    # Some say how far a place is, in metres, and some how near. Near is larger on the page.
    if getattr(pipe.model.config, "depth_estimation_type", None) == "metric" or pipe.model.config.model_type in ("zoedepth", "depth_pro", "glpn"):
        far = 1 / far.clamp(min=1e-3)
    return {"kind": "depth", "depth": media.tensor(far, "float32")}


def boxes(found, image):
    wide, high = image.size
    return {
        "kind": "boxes",
        "boxes": [
            {
                "label": one["label"], "score": one["score"], "x": one["box"]["xmin"] / wide, "y": one["box"]["ymin"] / high,
                "width": (one["box"]["xmax"] - one["box"]["xmin"]) / wide, "height": (one["box"]["ymax"] - one["box"]["ymin"]) / high,
            }
            for one in found
        ],
    }


def detect(pipe, said, settings):
    image = media.picture(media.first(said, "image"))
    return boxes(pipe(image, threshold=FAINTEST), image)


def look(pipe, said, settings):
    image = media.picture(media.first(said, "image"))
    return boxes(pipe(image, candidate_labels=labels(said), threshold=FAINTEST), image)


def drawn(mask):
    return media.tensor((np.asarray(mask) > 0).astype(np.uint8), "uint8")


def segment(pipe, said, settings):
    found = pipe(media.picture(media.first(said, "image")))
    return {"kind": "masks", "masks": [{"label": one["label"], "score": 1.0 if one["score"] is None else one["score"], "mask": drawn(one["mask"])} for one in found[:MOST_MASKS]]}


def outline(pipe, said, settings):
    """The shape of what is at each point, or of everything there is."""
    image = media.picture(media.first(said, "image"))
    if not said["points"]:
        found = pipe(image)
        return {"kind": "masks", "masks": [{"label": f"Shape {index + 1}", "score": float(score), "mask": drawn(mask)} for index, (mask, score) in enumerate(zip(found["masks"][:MOST_MASKS], found["scores"]))]}
    points = [[[[one["x"] * image.width, one["y"] * image.height]] for one in said["points"]]]
    inputs = pipe.processor(images=image, input_points=points, input_labels=[[[1]] * len(said["points"])], return_tensors="pt").to(pipe.model.device)
    inputs["pixel_values"] = inputs["pixel_values"].to(pipe.model.dtype)
    sizes = {key: inputs.pop(key) for key in ("original_sizes", "reshaped_input_sizes") if key in inputs}
    found = pipe.model(**inputs)
    masks = pipe.processor.post_process_masks(found.pred_masks.float().cpu(), **{key: value.cpu() for key, value in sizes.items()})[0]
    scores = found.iou_scores[0].float().cpu()
    best = scores.argmax(-1)
    return {"kind": "masks", "masks": [{"label": f"Point {index + 1}", "score": float(scores[index, one]), "mask": drawn(masks[index, one])} for index, one in enumerate(best)]}


def watch(pipe, said, settings):
    with media.video(media.first(said, "video")) as held:
        return shares(pipe(held.name))


def fill(pipe, said, settings):
    words = said["words"].replace("[MASK]", pipe.tokenizer.mask_token).replace("<mask>", pipe.tokenizer.mask_token)
    if words.count(pipe.tokenizer.mask_token) != 1:
        raise Fault("input", "put one [MASK] in the sentence, where the missing word is")
    return {"kind": "shares", "shares": [{"name": one["token_str"].strip(), "share": one["score"]} for one in pipe(words)]}


def sort(pipe, said, settings):
    found = pipe(said["words"], candidate_labels=labels(said))
    return {"kind": "shares", "shares": [{"name": name, "share": share} for name, share in zip(found["labels"], found["scores"])]}


def told(what):
    """One whose answer is read as it comes."""
    return lambda pipe, said, settings: {"kind": "json", "value": plain(pipe(what(said)))}


def image_of(said):
    return media.picture(media.first(said, "image"))


def words_of(said):
    return said["words"]


# How each is asked, and how its answer is drawn. The names are both Hugging Face's task and the library's own.
TASKS = {
    "automatic-speech-recognition": transcribe,
    "text-to-speech": speak,
    "text-to-audio": speak,
    "depth-estimation": depth,
    "object-detection": detect,
    "zero-shot-object-detection": look,
    "image-segmentation": segment,
    "mask-generation": outline,
    "image-classification": lambda pipe, said, settings: shares(pipe(image_of(said))),
    "zero-shot-image-classification": lambda pipe, said, settings: shares(pipe(image_of(said), candidate_labels=labels(said))),
    "audio-classification": lambda pipe, said, settings: shares(pipe(hears(pipe, said))),
    "video-classification": watch,
    "text-classification": lambda pipe, said, settings: shares(pipe([said["words"]], top_k=None)[0]),
    "zero-shot-classification": sort,
    "fill-mask": fill,
    "token-classification": lambda pipe, said, settings: {"kind": "json", "value": plain(pipe(said["words"], aggregation_strategy="simple"))},
    "feature-extraction": told(words_of),
    "image-feature-extraction": told(image_of),
}
# Loaded by the name of a task it is the same as.
SAME = {"sentence-similarity": "feature-extraction"}


class Tasked:
    """Asked through the library's own way of doing its task. Where it has none, bare, with whatever its first layer takes."""

    def __init__(self, path, task, code, room):
        self.task = SAME.get(task, task)
        self.place = place(path, room, squeezes=False)
        how = {"dtype": self.place.dtype, "trust_remote_code": code}
        if self.task in TASKS:
            extra = {"processor": AutoProcessor.from_pretrained(path, trust_remote_code=code)} if self.task == "mask-generation" else {}
            self.pipe = pipeline(self.task, model=path, device=self.place.device, **how, **extra)
            self.model = self.pipe.model
        else:
            self.pipe = None
            self.model = AutoModel.from_pretrained(path, device_map=self.place.device, **how).eval()
            self.path, self.code = path, code
        self.bytes = taken(self.model, self.place.device)

    def ask(self, request, say, stop):
        said = request["input"]
        if said["raw"] is not None:
            return {"kind": "json", "value": plain(self.written(said))}
        if self.pipe is None:
            raise Fault("unknown", f"how to ask a model for {self.task or 'a task it does not name'} is not known here — write what its first layer takes as JSON")
        return TASKS[self.task](self.pipe, said, request["settings"])

    def written(self, said):
        """JSON by hand: `inputs` and `parameters` as Hugging Face's own service takes them, or a bare model's arguments."""
        given = put(json.loads(said["raw"]), said["media"])
        if self.pipe is not None:
            if isinstance(given, dict) and "inputs" in given:
                return self.pipe(given["inputs"], **given.get("parameters", {}))
            return self.pipe(given)
        if not isinstance(given, dict):
            raise Fault("input", "write an object: each name one of the arguments the model is called with")
        if isinstance(given.get("text"), str):
            given = {**given, **AutoTokenizer.from_pretrained(self.path, trust_remote_code=self.code)(given.pop("text"), return_tensors="pt")}
        return self.model(**{key: self.number(value) for key, value in given.items()})

    def number(self, value):
        value = torch.tensor(value) if isinstance(value, list) else value
        if not torch.is_tensor(value):
            return value
        return value.to(self.model.device, self.place.dtype if value.is_floating_point() else None)


def put(value, given):
    """The same JSON, with what is attached in place of where it is named."""
    if isinstance(value, dict):
        return {key: put(one, given) for key, one in value.items()}
    if isinstance(value, list):
        return [put(one, given) for one in value]
    if isinstance(value, str) and value.startswith("attachment:"):
        which = value.removeprefix("attachment:")
        if not which.isdigit() or not 0 < int(which) <= len(given):
            raise Fault("input", f"{value} is not attached")
        one = given[int(which) - 1]
        return media.picture(one) if one["mime"].startswith("image/") else media.sound(one) if one["mime"].startswith("audio/") else media.video(one).name
    return value
