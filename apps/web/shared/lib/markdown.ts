const orphanMarker = /(^|\n)(\d{1,3})(?:\.|．)[ \t]*(?:\r?\n[ \t]*)+(?=\S)/g;

type OffsetChange = { end: number; removed: number };

function normalize(markdown: string, passes?: OffsetChange[][]): string {
  let current = markdown.replace(/\uFF5C/g, "|");
  for (let index = 0; index < 8; index += 1) {
    const changes: OffsetChange[] = [];
    let removed = 0;
    const next = passes ? current.replace(orphanMarker, (match, prefix: string, digits: string, start: number) => {
      const replacement = prefix + digits + ". ";
      // The final space represents all original whitespace after the marker.
      removed += match.length - replacement.length;
      changes.push({ end: start + match.length - removed, removed });
      return replacement;
    }) : current.replace(orphanMarker, "$1$2. ");
    if (next === current) break;
    if (passes) passes.push(changes);
    current = next;
  }
  return current;
}

export function preprocessMarkdown(markdown: string): string {
  return normalize(markdown);
}

export function prepareArtifactMarkdown(content: string) {
  const passes: OffsetChange[][] = [];
  const markdown = normalize(content, passes);
  passes.reverse();
  return { markdown, sourceOffset(offset: number) {
    for (const changes of passes) {
      let left = 0;
      let right = changes.length;
      while (left < right) {
        const middle = Math.floor((left + right) / 2);
        if (changes[middle].end <= offset) left = middle + 1;
        else right = middle;
      }
      if (left > 0) offset += changes[left - 1].removed;
    }
    return offset;
  } };
}
