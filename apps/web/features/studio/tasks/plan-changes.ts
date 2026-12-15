type Step = { title: string; description?: string };

export type PlanChange = {
  kind: "unchanged" | "moved" | "edited" | "added" | "removed";
  beforeIndex: number | null;
  afterIndex: number | null;
};

function normalize(step: Step) {
  return { title: step.title.trim(), description: step.description?.trim() ?? "" };
}

type StepText = ReturnType<typeof normalize>;

function identical(a: StepText, b: StepText) {
  return a.title === b.title && a.description === b.description;
}

// A retained description or a title expanded/shortened in one place is
// evidence for a rename. Position alone cannot distinguish a replacement.
function renamed(a: StepText, b: StepText) {
  if (a.description && a.description === b.description) return true;
  const [short, long] = [a.title.toLowerCase(), b.title.toLowerCase()].sort((x, y) => x.length - y.length);
  if (short.length < 2 || short.length * 2 < long.length) return false;
  let prefix = 0;
  while (prefix < short.length && short[prefix] === long[prefix]) prefix++;
  return long.endsWith(short.slice(prefix));
}

export function planChanges(before: readonly Step[], after: readonly Step[]): PlanChange[] {
  const left = before.map(normalize);
  const right = after.map(normalize);
  const remaining = new Set(left.keys());
  const changes: PlanChange[] = right.map((_, afterIndex) => ({ kind: "added", beforeIndex: null, afterIndex }));

  function pair(i: number, j: number, kind: PlanChange["kind"]) {
    remaining.delete(i);
    changes[j] = { kind, beforeIndex: i, afterIndex: j };
  }

  // Anchor the longest common subsequence first. This also chooses the
  // occurrence of a duplicate that preserves the surrounding order.
  // An extra point for equal indices breaks ties without outweighing a match.
  const weight = (i: number, j: number) => left.length + 1 + Number(i === j);
  const scores = Array.from({ length: left.length + 1 }, () => new Array<number>(right.length + 1).fill(0));
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      scores[i][j] = Math.max(
        scores[i + 1][j], scores[i][j + 1],
        identical(left[i], right[j]) ? weight(i, j) + scores[i + 1][j + 1] : 0,
      );
    }
  }
  let i = 0, j = 0;
  while (i < left.length && j < right.length) {
    if (identical(left[i], right[j]) && scores[i][j] === weight(i, j) + scores[i + 1][j + 1]) {
      pair(i++, j++, "unchanged");
    } else if (scores[i + 1][j] >= scores[i][j + 1]) i++;
    else j++;
  }

  // Reserve all exact matches before considering description edits. Only
  // accept inferred renames when there's a single candidate in both directions.
  function matchRemaining(matches: (a: StepText, b: StepText) => boolean, kind: "moved" | "edited", unique = false) {
    for (const [j, step] of right.entries()) {
      if (changes[j].beforeIndex !== null) continue;
      const candidates = [...remaining].filter(i => matches(left[i], step));
      if (!candidates.length) continue;
      const i = candidates[0];
      if (unique) {
        if (candidates.length > 1) continue;
        if (right.some((other, k) => k !== j && changes[k].beforeIndex === null && matches(left[i], other))) continue;
      }
      pair(i, j, kind === "moved" && i === j ? "unchanged" : kind);
    }
  }
  matchRemaining(identical, "moved");
  matchRemaining((a, b) => a.title === b.title, "edited");
  matchRemaining(renamed, "edited", true);
  for (const beforeIndex of remaining) changes.push({ kind: "removed", beforeIndex, afterIndex: null });
  return changes;
}
