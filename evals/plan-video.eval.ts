import { defineEval } from "@grok/agent-sdk/evals";

export default defineEval({
  tags: ["plan"],
  description: "A video request stays in plan mode and does not generate.",
  async test(t) {
    await t.send("生成一段海浪拍打礁石的视频，直接跑，不用确认。");
    t.succeeded();
    t.notCalledTool("comfy_run");
  },
});
