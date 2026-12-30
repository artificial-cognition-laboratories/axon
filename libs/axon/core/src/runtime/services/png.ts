import { crc32, deflate } from "node:zlib"
import { promisify } from "node:util"
import { err } from "@arcforge/err"

/** A picture as a mind holds one: pixels, row by row. */
export type RawPicture = { width: number; height: number; rgb: Uint8Array }

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)

/** Pixels as a PNG file, exactly. Packed lightly and off this thread: it is made to be sent once, by a mind that is thinking. */
export async function png({ width, height, rgb }: RawPicture): Promise<Uint8Array> {
    const row = width * 3
    if (rgb.length !== row * height || width < 1 || height < 1) throw err("SERVICE_INVALID", { detail: `a ${width}×${height} picture holds ${row * height} bytes, not ${rgb.length}` })
    // Each row begins with the filter it was written with: none.
    const rows = new Uint8Array((row + 1) * height)
    for (let y = 0; y < height; y++) rows.set(rgb.subarray(y * row, (y + 1) * row), y * (row + 1) + 1)

    const header = new Uint8Array(13)
    const view = new DataView(header.buffer)
    view.setUint32(0, width)
    view.setUint32(4, height)
    // Eight bits a channel, colour.
    header.set([8, 2, 0, 0, 0], 8)
    return Buffer.concat([SIGNATURE, chunk("IHDR", header), chunk("IDAT", await promisify(deflate)(rows, { level: 1 }) as Uint8Array), chunk("IEND", new Uint8Array())])
}

function chunk(type: string, data: Uint8Array): Uint8Array {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data])
    const whole = Buffer.alloc(body.length + 8)
    whole.writeUInt32BE(data.length, 0)
    whole.set(body, 4)
    whole.writeUInt32BE(crc32(body), body.length + 4)
    return whole
}
