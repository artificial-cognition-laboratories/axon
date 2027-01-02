"""Which library a directory is for, and how a model of it is asked."""

import json
import os

import torch

# A model that calls for a program of its own at run time finds none of it. Answers do not train anything.
torch.set_grad_enabled(False)


def read(path, file):
    try:
        with open(os.path.join(path, file), encoding="utf-8") as held:
            return json.load(held)
    except FileNotFoundError:
        return {}


def load(path, task, code, room):
    """The model, and what the daemon is told of it: what it takes, where it is, and what was done to fit it there."""
    config = read(path, "config.json")
    if os.path.exists(os.path.join(path, "model_index.json")):
        from .pipelines import Painter

        model = Painter(path, task, code, room)
    elif os.path.exists(os.path.join(path, "decision.json")) or any(name.endswith("ForDecision") for name in config.get("architectures") or []):
        from .decision import Decider

        model = Decider(path, code, room)
    elif os.path.exists(os.path.join(path, "modules.json")):
        from .sentences import Sentences

        model = Sentences(path, code, room)
    else:
        from .talk import TALKS, Talker
        from .tasks import Tasked

        model = Talker(path, task, code, room) if task in TALKS else Tasked(path, task, code, room)
    return model, {"bytes": model.bytes, "device": "gpu" if model.place.device == "cuda" else "cpu", "note": model.place.note}
