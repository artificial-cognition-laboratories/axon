"""Pictures, sounds and videos, in and out of the `data:` addresses a page has them as."""

import base64
import io
import shutil
import subprocess
import tempfile

import numpy as np
import torch
from PIL import Image, ImageOps

from .wire import Fault

# A longer side than this is made smaller, as it is for every other runtime.
LARGEST = 1600


def raw(medium):
    return base64.b64decode(medium["uri"].partition(",")[2])


def uri(mime, data):
    return f"data:{mime};base64,{base64.b64encode(data).decode()}"


def ffmpeg(arguments, data):
    program = shutil.which("ffmpeg")
    if program is None:
        raise Fault("input", "sounds and videos are read with ffmpeg, which is not on this machine")
    done = subprocess.run([program, "-v", "error", *arguments], input=data, capture_output=True)
    if done.returncode:
        raise Fault("input", f"ffmpeg could not do it: {done.stderr.decode(errors='replace').strip()[-400:]}")
    return done.stdout


def picture(medium):
    try:
        image = ImageOps.exif_transpose(Image.open(io.BytesIO(raw(medium)))).convert("RGBA")
    except OSError as cause:
        raise Fault("input", f"the picture could not be read: {cause}") from cause
    image.thumbnail((LARGEST, LARGEST))
    # What can be seen through is white, as on paper.
    return Image.alpha_composite(Image.new("RGBA", image.size, "white"), image).convert("RGB")


def sound(medium, rate=16000):
    """One channel, as numbers from -1 to 1."""
    return np.frombuffer(ffmpeg(["-i", "pipe:0", "-f", "f32le", "-ac", "1", "-ar", str(rate), "pipe:1"], raw(medium)), np.float32).copy()


def video(medium):
    """A file, which is what is read a frame at a time. It goes when the process does."""
    held = tempfile.NamedTemporaryFile(suffix=".mp4")
    held.write(raw(medium))
    held.flush()
    return held


def of(request, kind):
    return [one for one in request["media"] if one["mime"].startswith(f"{kind}/")]


def first(request, kind):
    found = of(request, kind)
    if not found:
        raise Fault("input", {"image": "it takes a picture", "audio": "it takes a sound", "video": "it takes a video"}[kind])
    return found[0]


def png(image):
    held = io.BytesIO()
    image.save(held, "PNG")
    return uri("image/png", held.getvalue())


def wav(samples, rate):
    """Samples in the shape a library gives them, mono or with channels first."""
    import wave

    samples = np.asarray(samples, np.float32).squeeze()
    if samples.ndim > 1:
        samples = samples.mean(axis=int(np.argmin(samples.shape)))
    held = io.BytesIO()
    with wave.open(held, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(int(rate))
        out.writeframes((np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes())
    return {"kind": "audio", "uri": uri("audio/wav", held.getvalue()), "durationMs": 1000 * len(samples) / rate}


def webm(frames, rate):
    """Frames as pictures, or as numbers from 0 to 1. VP9, since an editor's own browser plays no H.264."""
    images = [np.asarray(frame) for frame in frames]
    images = [image if image.dtype == np.uint8 else (np.clip(image, 0, 1) * 255).astype(np.uint8) for image in images]
    height, width = images[0].shape[:2]
    with tempfile.NamedTemporaryFile(suffix=".webm") as held:
        ffmpeg(["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{width}x{height}", "-r", str(rate), "-i", "pipe:0", "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "30", "-pix_fmt", "yuv420p", "-y", held.name], b"".join(image.tobytes() for image in images))
        return {"kind": "video", "uri": uri("video/webm", held.read())}


def tensor(values, dtype):
    """As the page draws it: `TensorOutput`."""
    held = np.ascontiguousarray(values.detach().float().cpu().numpy() if isinstance(values, torch.Tensor) else values).astype(dtype)
    return {"kind": "tensor", "dims": list(held.shape), "dtype": dtype, "data": base64.b64encode(held.tobytes()).decode()}
