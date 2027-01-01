const START = Buffer.from([0xff, 0xd8, 0xff])
const END = Buffer.from([0xff, 0xd9])

/**
 * Jpegs — whole pictures out of a stream of them, laid end to end. Neither mark
 * can be inside a picture ffmpeg wrote: it escapes the pixels, and adds no thumbnail.
 */
export function Jpegs(whole: (picture: Buffer) => void) {
    let waiting: Buffer = Buffer.alloc(0)
    /** How much of it has been looked through for the end. */
    let looked = 0

    return {
        take(bytes: Buffer): void {
            waiting = waiting.length > 0 ? Buffer.concat([waiting, bytes]) : bytes
            for (let end = waiting.indexOf(END, looked); end >= 0; end = waiting.indexOf(END, looked)) {
                const start = waiting.indexOf(START)
                if (start < 0 || start > end) throw new Error("what the recorder sent is not a stream of JPEG pictures")
                whole(waiting.subarray(start, end + END.length))
                waiting = waiting.subarray(end + END.length)
                looked = 0
            }
            // The mark may be split between this and what comes next.
            looked = Math.max(0, waiting.length - 1)
        },
    }
}

/** How large a JPEG is, from its frame header. */
export function sizeOf(picture: Buffer): { width: number; height: number } {
    for (let at = 2; at + 9 < picture.length;) {
        const marker = picture[at + 1]!
        // A frame header is any of these but the three that are tables.
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: picture.readUInt16BE(at + 5), width: picture.readUInt16BE(at + 7) }
        at += 2 + picture.readUInt16BE(at + 2)
    }
    throw new Error("a JPEG picture with no frame header")
}
