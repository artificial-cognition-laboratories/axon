export default defineCognet({
    mode: { kind: "continuous", hz: 30 },

    uses: {
        main: { interface: "chat@1", requires: { context: { min: 32_000 } }, primary: true },
        asr: { interface: "speech-to-text@1" },
        tts: { interface: "text-to-speech@1" },
    },
})
