---
description: 要改用模板以外的模型、文本编码器、VAE 或 LoRA，或确实要调用 civitai_search 并传入 local_files 时，才用 comfy_ping、comfy_models 和工作流目录判断家族是否兼容。沿用模板默认且不做 Civitai 检索时不调用 comfy_models。视频、改图和未登记基模改走 feasibility-plan。
---

# 库存与家族兼容

生成前要提议新的模型、编码器、VAE 或 LoRA，或要把 Civitai 结果写进参数表时，先走本流程。文件名只能来自这里列出的真实来源。

1. 连通性不确定，或用户在问 GPU 是否可用时，调用 `comfy_ping`。失败就停，原样说明，不要编造设备或地址。
2. 只有要改用模板以外的 UNET、文本编码器、VAE 或 LoRA，或确实要调用 `civitai_search` 并传入 `local_files` 时，才调用 `comfy_models`。要写入的文件名必须来自它的返回值。`loras` 就是本机 LoRA 清单，检索时放进 `local_files`。不做 Civitai 检索且沿用模板默认时，不调用 `comfy_models`，文件名照模板写。
3. 工作流只认 `bot/lib/workflows/catalog.ts` 里已登记的条目。`qwen21_uc_t2i` 是文生图，家族 `qwen-image`，用上面的确认参数表。采样器和调度器默认不传。`qwen21_ausboss_gen_edit` 用它自己的表：`mode`、提示词、步数、种子；改图再加 `image`（Comfy 已有名字或本机图片路径），文生再加宽高。不要把改图参数写进 `qwen21_uc_t2i` 的表。视频、放大、Fast、自动写提示词、多张参考图和未登记基模走 Skill `feasibility-plan`：可以检索并标明缺失，结果不写入确认表，也不要用另一张工作流假装完成。
4. `qwen21_uc_t2i` 只能采用 Qwen-Image 家族（Civitai 的 base model 如 `Qwen`、`Qwen 2`、`Qwen 2.1`）。SDXL、Flux、Pony、Illustrious、SD 1.5、Z-Image、视频基模一律不能写进这张表。
5. 传给 Civitai 工具的 `local_files` 只能包含你实际见过的名字：`comfy_models` 返回的模型、文本编码器、VAE 和 `loras`，加上工作流模板里的默认文件名、`recipe_list` 里的文件名，以及用户本轮明确写出的文件名。不要把猜测的文件名塞进去。
6. 提示词含独立单词 `mom` 且基模文件名属于 Qwen-Image-2.1 时，`comfy_run` 会自动加入 `mom_face_qwen21_r16.safetensors`（强度 0.8）。用户指定的 LoRA 或 `disable_lora` 优先。基模不是这个家族时工具会跳过，并在 `lora_note` 里说明。
