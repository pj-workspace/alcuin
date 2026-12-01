export function appendComposerInstruction(draft: string, instruction: string): string {
  if (draft === instruction || draft.endsWith(`\n\n${instruction}`)) return draft;
  return draft ? `${draft}\n\n${instruction}` : instruction;
}
