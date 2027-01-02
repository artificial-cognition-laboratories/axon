/**
 * What the Python program is asked to do with diffusers, by Hugging Face's
 * name for it. Any other task goes to transformers. The program's own table is
 * in `host/pipelines.py`, and a test holds the two together.
 */
export const asked = {
    pipelines: new Set(["text-to-image", "image-to-image", "image-text-to-image", "text-to-video", "image-to-video", "image-text-to-video", "text-to-audio"]) as ReadonlySet<string>,
}
