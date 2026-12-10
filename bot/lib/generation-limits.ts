import * as z from "zod/v4";

export const MIN_SIDE = 8;
export const MAX_SIDE = 2048;
/** 1024×2048. 1080×1920 stays under this. */
export const MAX_PIXELS = 1024 * 2048;
export const MAX_STEPS = 60;
export const MAX_BATCH = 4;
export const DEFAULT_SIDE = 1024;

export const MOM_LORA_NAME = "mom_face_qwen21_r16.safetensors";
export const MOM_LORA_STRENGTH = 0.8;

export const sideSchema = z
  .number()
  .int()
  .min(MIN_SIDE)
  .max(MAX_SIDE)
  .refine((value) => value % 8 === 0, { message: "must be a multiple of 8" });

export const stepsSchema = z.number().int().min(1).max(MAX_STEPS);

export const batchSchema = z.number().int().min(1).max(MAX_BATCH);

export function promptTriggersMomLora(prompt: string): boolean {
  return /\bmom\b/i.test(prompt);
}

export function modelAcceptsMomLora(model: string): boolean {
  return /qwen[-_. ]?image[-_. ]?2\.1/i.test(model);
}

export function pixelCapMessage(width: number, height: number): string | null {
  if (width * height > MAX_PIXELS) {
    return `width × height must be at most ${MAX_PIXELS} pixels (${width}×${height} is ${width * height}).`;
  }
  return null;
}

export function assertGenerationSize(width: number, height: number): void {
  assertSide("width", width);
  assertSide("height", height);
  const pixels = pixelCapMessage(width, height);
  if (pixels) throw new Error(pixels);
}

export function assertSteps(steps: number): void {
  if (!Number.isInteger(steps) || steps < 1 || steps > MAX_STEPS) {
    throw new Error(`steps must be an integer between 1 and ${MAX_STEPS}.`);
  }
}

function assertSide(label: string, value: number): void {
  if (!Number.isInteger(value) || value < MIN_SIDE || value > MAX_SIDE || value % 8 !== 0) {
    throw new Error(
      `${label} must be a multiple of 8 between ${MIN_SIDE} and ${MAX_SIDE}.`,
    );
  }
}
