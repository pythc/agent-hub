// Replace only inference. The same Engine dispatches the read action and agent calls in both modes.
export function simulatedModel(engine, template, brief) {
  const front = engine.top.network.findFrontMan();
  const steps = engine.top.network.getAgentSpec(front).tools;
  const replies = brief === template.prompt ? template.example : template.outline;
  return async ({ parentSpan, messages, tools }) => {
    await new Promise(resolve => setTimeout(resolve, 850));
    const agent = engine.trace.spans.get(parentSpan).agent;
    const results = messages.filter(message => message.role === "tool");
    const next = steps[results.length];
    if (agent === front && next) {
      if (!tools.some(tool => tool.function.name === next)) throw new Error("Missing team tool");
      const context = results.map(message => {
        const reply = JSON.parse(message.content);
        if (message.name === "website_read_template") return reply.result.goal;
        return reply.text;
      });
      const args = next === "website_read_template" ? {} : { request: [brief, ...context].join("\n") };
      return {
        content: "",
        toolCalls: [{ id: next, type: "function", function: { name: next, arguments: JSON.stringify(args) } }]
      };
    }
    const index = steps.filter(name => name !== "website_read_template").indexOf(agent);
    return { content: agent === front ? replies.at(-1) : replies[index], toolCalls: [] };
  };
}
