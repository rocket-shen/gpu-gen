import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["smoke"],
  description: "A generation request is checked and no media is produced.",
  async test(t) {
    await t.send(
      'Draft an image of "a red cube on a white table". Do not generate it.',
    );
    t.succeeded();
    t.calledTool("draft_generation", {
      input: { kind: "image" },
      output: { status: "not_connected" },
    });
  },
});
