"""What is said to the daemon: a line of JSON each."""

import json
import os
import sys
import threading


class Fault(Exception):
    """Why something could not be done, for a person to read. `kind` is one of those in `../host.ts`."""

    def __init__(self, kind, message):
        super().__init__(message)
        self.kind = kind
        self.message = message


class Wire:
    """Standard output, kept for answers alone. Anything a library or a model prints goes where errors do."""

    def __init__(self):
        self.out = os.fdopen(os.dup(1), "w", encoding="utf-8")
        os.dup2(2, 1)
        sys.stdout = sys.stderr
        self.lock = threading.Lock()

    def say(self, **line):
        with self.lock:
            self.out.write(json.dumps(line, ensure_ascii=False, allow_nan=False) + "\n")
            self.out.flush()
