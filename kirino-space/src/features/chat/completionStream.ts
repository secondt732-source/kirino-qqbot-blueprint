// Both browser paths consume the same OpenAI-compatible stream. Do not promote
// a partial, interrupted or unread stream to a finished conversational turn.
export function completionStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onComplete: (reply: string) => void,
): ReadableStream<string> {
  let cancelled = false;
  return new ReadableStream<string>({
    async start(controller) {
      const decoder = new TextDecoder();
      let buffer = "";
      let combined = "";
      let completed = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (cancelled) return;
          buffer += done ? decoder.decode() + "\n" : decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? "";
          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (payload === "[DONE]") completed = true;
            if (!payload || completed) continue;
            try {
              const piece = JSON.parse(payload)?.choices?.[0]?.delta?.content;
              if (typeof piece === "string" && piece) {
                combined += piece;
                controller.enqueue(piece);
              }
            } catch {} // Ignore non-content events.
          }
          if (done) break;
        }
        if (completed && combined.trim()) onComplete(combined);
        controller.close();
      } catch (err) {
        if (!cancelled) controller.error(err);
      } finally {
        reader.releaseLock();
      }
    },
    async cancel() {
      cancelled = true;
      await reader.cancel().catch(() => {});
    },
  });
}
