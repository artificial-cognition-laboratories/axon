/**
 * default-mk2 — a mind around a model that holds its own conversation.
 *
 * It says what is new, hears what the model does, runs the code it asks for,
 * and puts all of it in the chat. With nothing said and nothing under way it
 * does not run at all. Which model it is, is the user's to choose.
 */
export default defineCognet({
    mode: { kind: "reactive" },

    // Its model hears what is said to it, and has no use yet for a screen or a camera.
    streams: [],

    uses: {
        main: { interface: "converse@1", primary: true },
    },
})
