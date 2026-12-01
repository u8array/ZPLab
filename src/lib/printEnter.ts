import type { PreflightFinding } from "@zplab/core/lib/preflight";
import { sameFindingLine } from "./printFields";

export interface EnterMemory {
  /** The findings a second Enter acknowledged. An acknowledgement says nothing about a send. */
  acknowledged: readonly PreflightFinding[];
  stoppedAt?: string;
}

export const NO_ENTER_MEMORY: EnterMemory = { acknowledged: [] };

/** Whether Enter stops at this value, and what the field remembers afterwards. A finding stops Enter until a second
 *  Enter on the same value acknowledges it, so a finding nobody can clear does not trap the keyboard. */
export function enterVerdict(memory: EnterMemory, value: string, findings: readonly PreflightFinding[]): { stop: boolean; memory: EnterMemory } {
  const unseen = findings.some((f) => !memory.acknowledged.some((known) => sameFindingLine(known, f)));
  if (unseen && memory.stoppedAt !== value) return { stop: true, memory: { acknowledged: memory.acknowledged, stoppedAt: value } };
  return { stop: false, memory: { acknowledged: findings } };
}

/** A stop counts only while its value stands, so a write that changed the value gives it up. */
export const withoutStop = (memory: EnterMemory): EnterMemory => ({ acknowledged: memory.acknowledged });
