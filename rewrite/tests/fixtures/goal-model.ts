import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export async function goalModel(
  replies: (string | [string, object])[] = [
    [
      "set_goal",
      {
        title: "Design review",
        outcome: "Book a review",
        nextCheck: new Date(Date.now() + 3600000).toISOString(),
      },
    ],
    "Click Start to track the design review.",
    ["ask_user", { question: "Which day?" }],
    ["bash", { command: "echo confirmed" }],
    "Review confirmed.",
    "[quiet]",
  ],
) {
  const requests: { messages: unknown[] }[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    const reply = replies.shift() ?? "[quiet]";
    const delta =
      typeof reply === "string"
        ? { role: "assistant", content: reply }
        : {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "call-" + requests.length,
                type: "function",
                function: {
                  name: reply[0],
                  arguments: JSON.stringify(reply[1]),
                },
              },
            ],
          };
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const [message, reason] of [
      [delta, null],
      [{}, typeof reply === "string" ? "stop" : "tool_calls"],
    ])
      res.write(
        "data: " +
          JSON.stringify({
            id: "fixture",
            object: "chat.completion.chunk",
            choices: [{ index: 0, delta: message, finish_reason: reason }],
          }) +
          "\n\n",
      );
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    requests,
    endpoint: {
      baseUrl: "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/v1",
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
