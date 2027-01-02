"""Models that write: chats, with pictures, sounds and videos or without, and the ones that rewrite what they are given."""

import torch
from transformers import (
    AutoModelForCausalLM,
    AutoModelForMultimodalLM,
    AutoModelForSeq2SeqLM,
    AutoProcessor,
    AutoTokenizer,
    BitsAndBytesConfig,
    StoppingCriteria,
    TextStreamer,
)

from . import media
from .fit import place, taken
from .wire import Fault

SENSES = (AutoModelForMultimodalLM, AutoProcessor)
REWRITES = (AutoModelForSeq2SeqLM, AutoTokenizer)
# What a task is loaded with.
TALKS = {
    "text-generation": (AutoModelForCausalLM, AutoTokenizer),
    "image-text-to-text": SENSES,
    "audio-text-to-text": SENSES,
    "video-text-to-text": SENSES,
    "any-to-any": SENSES,
    "visual-question-answering": SENSES,
    "document-question-answering": SENSES,
    "image-to-text": SENSES,
    "summarization": REWRITES,
    "translation": REWRITES,
    "text2text-generation": REWRITES,
}
LENGTH = 1024


class Stopped(StoppingCriteria):
    def __init__(self, stop):
        self.stop = stop

    def __call__(self, ids, scores, **_):
        return torch.full((ids.shape[0],), self.stop.is_set(), device=ids.device, dtype=torch.bool)


class Said(TextStreamer):
    """Each piece of it as it is written, and all of it after."""

    def __init__(self, tokenizer, say, skip_prompt):
        super().__init__(tokenizer, skip_prompt=skip_prompt, skip_special_tokens=True)
        self.say = say
        self.text = ""

    def on_finalized_text(self, text, stream_end=False):
        if text:
            self.text += text
            self.say({"type": "more", "text": text})


class Talker:
    def __init__(self, path, task, code, room):
        models, reads = TALKS[task]
        self.place = place(path, room, squeezes=True)
        squeeze = {"quantization_config": BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=self.place.dtype)} if self.place.squeezed else {}
        self.model = models.from_pretrained(path, dtype=self.place.dtype, device_map=self.place.device, trust_remote_code=code, **squeeze).eval()
        self.reads = reads.from_pretrained(path, trust_remote_code=code)
        self.tokenizer = getattr(self.reads, "tokenizer", self.reads)
        self.senses = reads is AutoProcessor
        self.bytes = taken(self.model, self.place.device)
        self.decider = None

    def ask(self, request, say, stop):
        said, settings = request["input"], request["settings"]
        if said["question"]:
            return self.decide(request, say, stop)
        if said["raw"] is not None:
            raise Fault("input", "a model that is talked to takes a message, and not JSON of its own")
        held = []
        inputs = self.chat(request, held) if getattr(self.reads, "chat_template", None) else self.bare(said)
        inputs = inputs.to(self.model.device)
        for key, value in inputs.items():
            if torch.is_tensor(value) and value.is_floating_point():
                inputs[key] = value.to(self.place.dtype)
        writes = Said(self.tokenizer, say, skip_prompt=not self.model.config.is_encoder_decoder)
        self.model.generate(**inputs, **generation(settings), streamer=writes, stopping_criteria=[Stopped(stop)])
        return {"kind": "text", "text": writes.text.strip()}

    def chat(self, request, held):
        """Everything said so far, in the model's own way of writing that down."""
        turns = [(one["said"], one["answered"]) for one in request["before"]] + [(request["input"], None)]
        system = (request["settings"].get("system") or "").strip()
        messages = [{"role": "system", "content": self.part(system)}] if system else []
        for said, answered in turns:
            messages.append({"role": "user", "content": self.parts(said, held)})
            if answered is not None:
                messages.append({"role": "assistant", "content": self.part(answered)})
        return self.reads.apply_chat_template(messages, add_generation_prompt=True, tokenize=True, return_dict=True, return_tensors="pt")

    def part(self, words):
        return [{"type": "text", "text": words}] if self.senses else words

    def parts(self, said, held):
        if not self.senses:
            if said["media"]:
                raise Fault("input", "it reads words only: it cannot see or hear what is attached")
            return said["words"]
        content = [{"type": "image", "image": media.picture(one)} for one in media.of(said, "image")]
        content += [{"type": "audio", "audio": media.sound(one, self.rate())} for one in media.of(said, "audio")]
        for one in media.of(said, "video"):
            held.append(media.video(one))
            content.append({"type": "video", "path": held[-1].name})
        return content + ([{"type": "text", "text": said["words"]}] if said["words"].strip() else [])

    def rate(self):
        return getattr(getattr(self.reads, "feature_extractor", None), "sampling_rate", 16000)

    def bare(self, said):
        """One that holds no conversation: it goes on from what it is given."""
        pictures = [media.picture(one) for one in media.of(said, "image")]
        words = said["words"].strip()
        if not self.senses:
            return self.reads(said["words"], return_tensors="pt")
        return self.reads(**({"images": pictures} if pictures else {}), **({"text": words} if words else {}), return_tensors="pt")

    def decide(self, request, say, stop):
        """Any model that writes can be held to a few answers, and asked how likely each is."""
        from .decision import Decider

        self.decider = self.decider or Decider.over(self)
        return self.decider.ask(request, say, stop)


def generation(settings):
    """What was asked for. Anything that was not is as the model's makers set it."""
    temperature, top = settings.get("temperature"), settings.get("topP")
    asked = {"max_new_tokens": int(settings.get("length") or LENGTH)}
    if temperature == 0:
        return {**asked, "do_sample": False, "temperature": None, "top_p": None, "top_k": None}
    if temperature is not None:
        asked.update(do_sample=True, temperature=float(temperature))
    if top is not None:
        asked.update(do_sample=True, top_p=float(top))
    return asked
