type Ref = { uri: string; mime: string }

/** A picture someone sent, as bytes: a mind reaches nothing outside itself, so one that is only pointed at is one it cannot see. */
export function shown(ref: Ref): Message["pictures"][number] {
    const whole = ref.uri.match(/^data:[^,]*;base64,(.*)$/s)
    if (!whole) throw new Error(`A picture has to come whole, as a data address. This one is at ${ref.uri.slice(0, 80)}`)
    return { mime: ref.mime, bytes: Uint8Array.fromBase64(whole[1]!) }
}
