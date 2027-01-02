/** The names the libraries save weights under: split or not, in half precision or not. Anything else beside them is for something else. */
const SAVED = /^(?:model|pytorch_model|diffusion_pytorch_model)(\.fp16)?(?:-\d+-of-\d+)?\.(safetensors|bin)$/
/** Weights in Mistral's own layout, adapters to another model, and what training left behind. */
const NOT_A_MODEL = /consolidated|adapter|lora|optimizer|training_args/i
/** What a library reads besides weights: settings, vocabularies, templates, and the model's own code. */
const SETTINGS = /\.(json|txt|model|jinja|py|tiktoken|spm|bpe|vocab|ya?ml)$/i
/** A step of a sentence-transformers model: `1_Pooling`. */
const STEP = /^\d+_[A-Za-z]+$/

export type PytorchPlan = { files: string[]; primary: string }

const directory = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")))
const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1)

/**
 * The files of a repository that its own library loads, once each: one copy of
 * the weights where it holds several, and none of what was converted for
 * something else. Null when it is not laid out for a library to load.
 */
export function pytorch(names: readonly string[]): PytorchPlan | null {
    const piped = names.includes("model_index.json")
    if (!piped && !names.includes("config.json")) return null
    const directories = [...new Set(names.map(directory))].filter(at => piped ? at !== "" && !at.includes("/") : at === "" || STEP.test(at))
    const weights = directories.flatMap(at => copy(names.filter(name => directory(name) === at), piped))
    const primary = weights[0]
    if (!primary) return null
    const settings = names.filter(name => SETTINGS.test(name) && (name.endsWith(".py") || ["", ...directories].includes(directory(name))))
    return { files: [...settings, ...weights], primary: primary }
}

/** One copy of one directory's weights. Half precision is half the download, and what a pipeline is run in anyway. */
function copy(names: readonly string[], halved: boolean): string[] {
    const saved = names.flatMap(name => {
        const match = SAVED.exec(base(name))
        return match ? [{ name: name, half: match[1] !== undefined, safe: match[2] === "safetensors" }] : []
    })
    for (const safe of [true, false]) for (const half of halved ? [true, false] : [false]) {
        const found = saved.filter(one => one.safe === safe && one.half === half)
        if (found.length) return found.map(({ name }) => name)
    }
    return names.filter(name => name.endsWith(".safetensors") && !NOT_A_MODEL.test(name))
}
