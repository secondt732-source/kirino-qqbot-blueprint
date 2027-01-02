import { planKirinoTurn } from "./kirino-dialogue.cjs";

export { requestsSilence, closesConversation, wantsSpace, correctsTurn, asksQuestion } from "./kirino-dialogue.cjs";

// Compatibility for hooks without access to the scoped conversation.
export function conversationFocus(text, mode) {
  return planKirinoTurn({ text, mode }).hint;
}
