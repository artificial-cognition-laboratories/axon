"""Models that choose: a situation, a question, and how likely each answer is."""

import json

from transformers import pipeline

from . import media
from .fit import place, taken
from .wire import Fault

NAME = "answer"


class Decider:
    def __init__(self, path, code, room):
        self.place = place(path, room, squeezes=False)
        self.pipe = pipeline("decision", model=path, device=self.place.device, dtype=self.place.dtype, trust_remote_code=code)
        self.bytes = taken(self.pipe.model, self.place.device)

    @classmethod
    def over(cls, talker):
        """One made of a model that is loaded already, to write."""
        made = cls.__new__(cls)
        made.place, made.bytes = talker.place, talker.bytes
        made.pipe = pipeline("decision", model=talker.model, tokenizer=talker.tokenizer, **({"processor": talker.reads} if talker.senses else {}))
        return made

    def ask(self, request, say, stop):
        said = request["input"]
        question = said["question"]
        if not question:
            raise Fault("input", "it answers a question: ask one, with the answers it may pick from")
        pictures = {f"[picture {index + 1}]": media.picture(one) for index, one in enumerate(media.of(said, "image"))}
        if len(pictures) < len(said["media"]):
            raise Fault("input", "the library that runs it reads words and pictures: it cannot hear a sound or watch a video yet")
        state = situation(said["words"])
        if pictures:
            state = {"situation": state, "pictures": " ".join(pictures)}
        options = question["options"]
        criteria = {} if question["type"] == "noul" else {"criteria": options if question["type"] == "score" else {option: option for option in options}}
        asked = {"state": state, "questions": {NAME: {"type": question["type"], "instructions": question["instructions"], **criteria}}}
        answer = self.pipe(asked, **({"assets": pictures} if pictures else {}))[NAME]
        if question["type"] == "noul":
            return {"kind": "shares", "shares": [{"name": "yes", "share": answer["noul"]}, {"name": "no", "share": 1 - answer["noul"]}]}
        named = answer.get("legend", {})
        return {"kind": "shares", "shares": [{"name": named.get(name, name), "share": share} for name, share in answer["probabilities"].items()]}


def situation(words):
    """Words, or a thing in JSON, which is then given as one."""
    if words.lstrip()[:1] in ("{", "["):
        try:
            return json.loads(words)
        except ValueError:
            pass
    return words
