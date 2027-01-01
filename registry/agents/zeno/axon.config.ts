import mind from "../../cognets/default-mk2/cognet.config"

// https://axon.arclabs.it/docs/v2/agent/config
export default defineAgent({
    cognet: mind,
    model: "claude:claude-opus-5-6",
    modules: [
        "@axon/fs",
        "@axon/subagent",
        "@axon/docs",
    ],
})
