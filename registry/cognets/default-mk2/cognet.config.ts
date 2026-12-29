/**
 * default-mk2 — a mind around a model that holds its own conversation.
 *
 * It says what is new, hears what the model does, runs the code it asks for,
 * and puts all of it in the chat. Which model it is, is the user's to choose.
 */
export default defineCognet({
    mode: { kind: "continuous", hz: 20 },

    uses: {
        main: { interface: "converse@1", primary: true },
    },
})
