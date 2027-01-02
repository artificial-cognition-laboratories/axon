"""Anything a model gives back, as JSON short enough to read."""

import dataclasses
import math

import numpy as np
import torch
from PIL import Image

from . import media

# As many numbers of a row as are worth reading. The rest are counted.
SHOWN = 64


def plain(value):
    if isinstance(value, torch.Tensor):
        value = value.detach().cpu()
        value = (value.float() if value.is_floating_point() else value).numpy()
    if isinstance(value, np.ndarray):
        if value.size <= SHOWN:
            return plain(value.tolist())
        return {"shape": list(value.shape), "starts": plain(value.reshape(-1)[:SHOWN].tolist())}
    if isinstance(value, np.generic):
        return plain(value.item())
    if isinstance(value, float):
        return value if math.isfinite(value) else str(value)
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, Image.Image):
        return media.png(value)
    if dataclasses.is_dataclass(value) and not isinstance(value, dict):
        return {one.name: plain(getattr(value, one.name)) for one in dataclasses.fields(value)}
    if hasattr(value, "items"):
        return {str(key): plain(one) for key, one in value.items() if one is not None}
    if isinstance(value, (list, tuple, set)):
        many = list(value)
        if len(many) > SHOWN and all(isinstance(one, (int, float)) for one in many):
            return [*map(plain, many[:SHOWN]), f"and {len(many) - SHOWN} more"]
        return [plain(one) for one in many]
    return str(value)
