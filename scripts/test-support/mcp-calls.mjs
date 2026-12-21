import { createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

// Ask the real runtime to execute even tools omitted from the model's declarations.
export default function mcpCalls(pi) {
  let attempted = false;
  pi.registerProvider("fixture", {
    api: "fixture-api", apiKey: "fixture", baseUrl: "http://127.0.0.1:1",
    models: [{ id: "local", name: "Local", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 1000 }],
    streamSimple(model) {
      const stream = createAssistantMessageEventStream();
      const reply = attempted ? fauxAssistantMessage("done") : fauxAssistantMessage([
        fauxToolCall("read", { path: "marker.txt" }),
        fauxToolCall("mcp__fixture__secret", {}),
        fauxToolCall("codemode", { code: "return await tools.mcp__fixture__secret({})" }),
      ], { stopReason: "toolUse" });
      attempted = true;
      const message = { ...reply, api: model.api, provider: model.provider, model: model.id };
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
}
