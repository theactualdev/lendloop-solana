import {
  CATEGORIES,
  CONDITIONS,
  TOOL_DESCRIPTION_MAX,
  TOOL_NAME_MAX,
  TOOL_NAME_MIN,
} from "@/convex/lib/constants";
import { cleanText } from "@/convex/lib/text";
import { LAMPORTS_PER_SOL, isValidDeposit } from "@/convex/lib/escrow";

/*
 * Client-side mirror of the checks in convex/tools.ts (cleanName,
 * cleanDescription, cleanCategory, cleanCondition), with the same limits and the
 * same name cleaning imported from convex/lib (pure modules, no server code).
 * Used for inline errors before submit; Convex stays the enforcement point.
 */

export { TOOL_NAME_MIN as NAME_MIN, TOOL_NAME_MAX as NAME_MAX, TOOL_DESCRIPTION_MAX as DESCRIPTION_MAX };

/** `deposit` is SOL as typed ("0.05"); it is sent as lamports. */
export type ToolInput = { name: string; category: string; condition: string; description: string; deposit: string };

/** "0.05" -> 50_000_000. Plain decimals with at most 9 places (a lamport); anything else is null. */
export function solToLamports(text: string): number | null {
  const m = /^(\d*)(?:\.(\d{0,9}))?$/.exec(text.trim());
  if (!m || (m[1] === "" && (m[2] ?? "") === "")) return null;
  return Number(m[1] || "0") * LAMPORTS_PER_SOL + Number((m[2] ?? "").padEnd(9, "0"));
}

/** 50_000_000 -> "0.05": the edit form's starting text. */
export function lamportsToSolText(lamports: number): string {
  const whole = Math.floor(lamports / LAMPORTS_PER_SOL);
  const frac = String(lamports % LAMPORTS_PER_SOL).padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
}
export type ToolErrors = Partial<Record<keyof ToolInput, string>>;

export function validateTool(input: ToolInput): ToolErrors {
  const errors: ToolErrors = {};
  const name = cleanText(input.name);
  if (name.length < TOOL_NAME_MIN || name.length > TOOL_NAME_MAX) {
    errors.name = `Use ${TOOL_NAME_MIN} to ${TOOL_NAME_MAX} characters.`;
  }
  if (!(CATEGORIES as readonly string[]).includes(input.category)) errors.category = "Pick a category.";
  if (!(CONDITIONS as readonly string[]).includes(input.condition)) errors.condition = "Pick a condition.";
  if (input.description.trim().length > TOOL_DESCRIPTION_MAX) {
    errors.description = `Keep it to ${TOOL_DESCRIPTION_MAX} characters or fewer.`;
  }
  const lamports = solToLamports(input.deposit);
  if (lamports === null || !isValidDeposit(lamports)) errors.deposit = "Use 0.001 to 2 SOL.";
  return errors;
}

export function hasErrors(errors: ToolErrors): boolean {
  return Object.keys(errors).length > 0;
}
