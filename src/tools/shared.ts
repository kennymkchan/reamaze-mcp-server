import { z } from "zod";

export const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

export const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Runs a tool body, turning its text or its failure into an MCP result. */
export async function respond(action: string, run: () => Promise<string>) {
  try {
    return { content: [{ type: "text" as const, text: await run() }] };
  } catch (error) {
    return {
      isError: true,
      content: [
        { type: "text" as const, text: `Error ${action}: ${errorMessage(error)}` },
      ],
    };
  }
}

export const slugSchema = z
  .string()
  .min(1)
  .describe("The conversation slug (identifier)");

export const pageSchema = z
  .number()
  .int()
  .positive()
  .default(1)
  .describe("Page number for pagination");

export const statusSchema = z.enum([
  "open",
  "responded",
  "done",
  "spam",
  "archived",
  "on hold",
]);
