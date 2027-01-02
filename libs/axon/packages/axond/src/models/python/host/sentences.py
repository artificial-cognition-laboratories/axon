"""Models that turn words into numbers, through sentence-transformers."""

from sentence_transformers import SentenceTransformer

from .fit import place, taken
from .plain import plain


class Sentences:
    def __init__(self, path, code, room):
        self.place = place(path, room, squeezes=False)
        self.model = SentenceTransformer(path, device=self.place.device, trust_remote_code=code, model_kwargs={"dtype": self.place.dtype})
        self.bytes = taken(self.model, self.place.device)

    def ask(self, request, say, stop):
        return {"kind": "json", "value": plain(self.model.encode(request["input"]["words"]))}
