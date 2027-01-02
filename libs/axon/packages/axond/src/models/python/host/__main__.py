"""Load the one model this process is for, and answer what is asked of it, one thing at a time."""

import json
import os
import queue
import sys
import threading
import traceback

from .wire import Fault, Wire

wire = Wire()
asked = queue.Queue()
stopped = {}


def listen():
    """Hear what is asked while the last is still being answered: to stop is one of the things that can be."""
    for line in sys.stdin:
        message = json.loads(line)
        if message["op"] == "stop":
            if message["id"] in stopped:
                stopped[message["id"]].set()
        else:
            stopped[message["id"]] = threading.Event()
            asked.put(message)
    # The daemon has gone, and there is nobody to answer.
    os._exit(0)


def fault(cause):
    """What went wrong, said as what a person can do about it."""
    import torch

    if isinstance(cause, Fault):
        return {"kind": cause.kind, "message": cause.message}
    if isinstance(cause, torch.OutOfMemoryError):
        return {"kind": "fit", "message": "the graphics card ran out of memory part way"}
    if isinstance(cause, MemoryError):
        return {"kind": "fit", "message": "this machine ran out of memory part way"}
    return {"kind": "run", "message": f"{type(cause).__name__}: {cause}"}


def main():
    model = None
    while True:
        message = asked.get()
        id, stop = message["id"], stopped[message["id"]]
        try:
            if message["op"] == "load":
                from .load import load

                model, facts = load(message["path"], message["task"], message["code"], message["room"])
                wire.say(id=id, value=facts)
            elif not stop.is_set():
                if model is None:
                    raise Fault("run", "it was asked before it was loaded")
                answer = model.ask(message["request"], lambda value: wire.say(id=id, value=value), stop)
                if not stop.is_set():
                    wire.say(id=id, value={"type": "answer", "answer": answer})
            wire.say(id=id, end=True)
        except Exception as cause:
            traceback.print_exc()
            line = fault(cause)
            if message["op"] == "load" and line["kind"] == "run":
                line["kind"] = "load"
            wire.say(id=id, fault=line)
        finally:
            del stopped[id]


threading.Thread(target=listen, daemon=True).start()
main()
