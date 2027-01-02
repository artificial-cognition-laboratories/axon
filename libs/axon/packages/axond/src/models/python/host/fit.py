"""Where a model goes, and how small it has to be made to go there."""

import json
import os
import struct
from dataclasses import dataclass

import torch

from .wire import Fault

GB = 1e9
# What answering takes besides the weights themselves, at the least.
WORKING = 0.6 * GB
# A model this small is run exactly as it was published: nothing is gained by halving it.
SMALL = 1.2 * GB
# What four bits take of what sixteen do, with what cannot be squeezed.
SQUEEZED = 0.33
WIDTHS = {"F64": 8, "I64": 8, "F32": 4, "I32": 4, "U32": 4, "F16": 2, "BF16": 2, "I16": 2, "U16": 2}


@dataclass
class Place:
    device: str
    dtype: torch.dtype
    squeezed: bool
    note: str | None


def size(count):
    return f"{count / GB:.1f} GB" if count >= GB else f"{count / 1e6:.0f} MB"


def weigh(path):
    """How many numbers its weights hold, and the kind most of them are, by directory."""
    found = {}
    for at, _, files in os.walk(path):
        for file in files:
            count, kind = 0, "F32"
            if file.endswith(".safetensors"):
                with open(os.path.join(at, file), "rb") as held:
                    header = json.loads(held.read(struct.unpack("<Q", held.read(8))[0]))
                kinds = {}
                for name, tensor in header.items():
                    if name == "__metadata__":
                        continue
                    start, end = tensor["data_offsets"]
                    kinds[tensor["dtype"]] = kinds.get(tensor["dtype"], 0) + (end - start) // WIDTHS.get(tensor["dtype"], 1)
                count, kind = sum(kinds.values()), max(kinds, key=kinds.get, default="F32")
            elif file.endswith(".bin"):
                # Reading one to find out is running it. They are nearly all from when everything was saved whole.
                count = os.path.getsize(os.path.join(at, file)) // 4
            if count:
                name = os.path.relpath(at, path)
                before = found.get(name, (0, kind))
                found[name] = (before[0] + count, before[1])
    return found


def spare():
    """Memory this machine could still give, for what runs on its processor."""
    try:
        with open("/proc/meminfo") as held:
            return next(int(line.split()[1]) * 1024 for line in held if line.startswith("MemAvailable"))
    except FileNotFoundError:
        return float("inf")


def free(room):
    """What is free on the graphics card, of what the daemon may use. None when there is no card."""
    if not torch.cuda.is_available():
        return None
    held = torch.cuda.mem_get_info()[0]
    return held if room is None else min(held, room)


def half(kind):
    """Sixteen bits, in the kind it was made in: some models made in bfloat16 answer nonsense in float16."""
    return torch.bfloat16 if kind == "BF16" else torch.float16


def emulated(kind):
    """This card has no bfloat16 of its own. It gets there several times slower than in full."""
    return kind == "BF16" and not torch.cuda.is_bf16_supported(including_emulation=False)


def place(path, room, squeezes):
    """On the card whole if it fits, at four bits if it may be squeezed, and else on the processor, slowly."""
    weighed = weigh(path).values()
    count = sum(many for many, _ in weighed)
    kind = max(weighed, key=lambda one: one[0], default=(0, "F32"))[1]
    card = free(room)
    if card is not None:
        left = card - WORKING
        slow = emulated(kind)
        if count * 4 <= (left if slow else min(SMALL, left)):
            return Place("cuda", torch.float32, False, None)
        if count * 2 <= left:
            return Place("cuda", half(kind), False, "slower than it could be: it was made in bfloat16, which this graphics card only imitates" if slow else None)
        if squeezes and count * 2 * SQUEEZED <= left:
            return Place("cuda", half(kind), True, "squeezed to four bits to fit the graphics card")
    small = kind in ("F16", "BF16")
    needs = count * (2 if small else 4)
    why = "there is no graphics card it can use" if card is None else f"it needs {size(count * 2 + WORKING)} of graphics memory, and {size(card) if card > 1e6 else 'none'} is free of what Axon may use"
    if needs + WORKING > spare():
        raise Fault("fit", f"{why}, and it does not fit in this machine's own memory either: {size(needs)} needed, {size(spare())} free")
    return Place("cpu", torch.bfloat16 if small else torch.float32, False, f"on the processor, which is slow: {why}")


def taken(model, device):
    """What it holds now that it is loaded, in bytes."""
    if device == "cuda":
        return torch.cuda.memory_reserved()
    return sum(one.numel() * one.element_size() for one in model.parameters())
