type Entry = { path: string }

/**
 * What this agent has to read, as a listing: the folder all of it is under,
 * then each folder's files. Names only. It is there to say what exists and
 * where; a model that wants something from it opens or searches the files.
 */
export function known(entries: readonly Entry[]): string {
    if (entries.length === 0) return ""
    const folders = new Map<string, string[]>()
    for (const { path } of [...entries].sort((a, b) => a.path.localeCompare(b.path))) {
        const cut = path.lastIndexOf("/") + 1
        folders.set(path.slice(0, cut), [...folders.get(path.slice(0, cut)) ?? [], path.slice(cut)])
    }
    const root = shared([...folders.keys()])
    return [root, ...[...folders].map(([folder, files]) => `${folder.slice(root.length) || "./"}: ${files.join(", ")}`)].join("\n")
}

/** The longest folder every one of them is in. */
function shared(folders: readonly string[]): string {
    return folders.reduce((root, folder) => {
        while (!folder.startsWith(root)) root = root.slice(0, root.lastIndexOf("/", root.length - 2) + 1)
        return root
    })
}
