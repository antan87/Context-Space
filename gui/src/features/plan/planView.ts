/**
 * The words the plan's screens share: who did something, when, the answers an AI suggests with its question, and why
 * it asks. Pure, so it is tested on its own.
 */

const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * Whether the plan document already opens with the workspace's goal: PLAN.md's intro has words. The brief beside it
 * then does not say the goal again. Nothing known yet, no PLAN.md and a blank intro all mean it does not.
 */
export function planStatesGoal(plan: { intro?: string | null } | null | undefined): boolean {
  return Boolean(plan?.intro?.trim());
}

/** The answers an AI suggested with its question, kept in the question's detail as "Suggested answers: A · B". */
export function suggestedAnswers(detail: string | undefined): string[] {
  const line = detail?.split('\n').find((candidate) => candidate.startsWith('Suggested answers: '));
  return line ? line.slice('Suggested answers: '.length).split(' · ').map((answer) => answer.trim()).filter(Boolean) : [];
}

/** Why the AI asks, as it wrote in the question's detail, without the suggested answers shown as buttons. */
export function questionWhy(detail: string | undefined): string {
  return detail?.split('\n').filter((line) => !line.startsWith('Suggested answers: ')).join('\n').trim() ?? '';
}

/** Who made a change, as the tab says it: You, the AI tool by name, or ContextSpace. */
export function whoName(by: string | undefined): string {
  const name = (by ?? 'agent').trim();
  if (/^user$/i.test(name)) return 'You';
  if (/^(agent|ai)$/i.test(name)) return 'The AI';
  if (/^contextspace$/i.test(name)) return 'ContextSpace';
  if (/^antigravity$/i.test(name)) return 'Antigravity';
  return sentenceCase(name);
}
