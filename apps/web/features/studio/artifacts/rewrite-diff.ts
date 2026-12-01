type TextRun = { text: string; changed: boolean };
type RewriteDiff = { original: TextRun[]; suggested: TextRun[] };

// Split at grapheme boundaries, keeping Latin words and numbers readable as units.
// CJK edits are often a single character, for example a weekday or a quantity.
function tokens(text: string, segmenter: Intl.Segmenter): string[] {
  const result: string[] = [];
  let word = "";
  for (const { segment } of segmenter.segment(text)) {
    if (/^[\p{Script=Latin}\p{M}\p{N}]+$/u.test(segment)) {
      word += segment;
    } else {
      if (word) result.push(word);
      word = "";
      result.push(segment);
    }
  }
  if (word) result.push(word);
  return result;
}

function append(runs: TextRun[], text: string, changed: boolean) {
  if (!text) return;
  const previous = runs.at(-1);
  if (previous?.changed === changed) previous.text += text;
  else runs.push({ text, changed });
}

// A coarse comparison remains available for whole-paragraph rewrites. Bound the
// alignment matrix and total input so opening a long review stays responsive.
export function compareRewrite(original: string, suggested: string): RewriteDiff | null {
  if (original === suggested || original.length + suggested.length > 32_768 || typeof Intl.Segmenter !== "function") return null;
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const left = tokens(original, segmenter);
  const right = tokens(suggested, segmenter);
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start++;
  let endLeft = left.length, endRight = right.length;
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
    endLeft--;
    endRight--;
  }

  const result: RewriteDiff = { original: [], suggested: [] };
  function common(text: string) {
    append(result.original, text, false);
    append(result.suggested, text, false);
  }
  common(left.slice(0, start).join(""));
  const rows = endLeft - start, cols = endRight - start;
  if (rows && cols && (rows + 1) * (cols + 1) <= 32_768) {
    const stride = cols + 1;
    const lengths = new Uint16Array((rows + 1) * stride);
    for (let i = rows - 1; i >= 0; i--) {
      for (let j = cols - 1; j >= 0; j--) {
        const pos = i * stride + j;
        lengths[pos] = left[start + i] === right[start + j]
          ? 1 + lengths[pos + stride + 1]
          : Math.max(lengths[pos + stride], lengths[pos + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < rows || j < cols) {
      const pos = i * stride + j;
      if (i < rows && j < cols && left[start + i] === right[start + j]) {
        common(left[start + i]);
        i++;
        j++;
      } else if (i < rows && (j === cols || lengths[pos + stride] >= lengths[pos + 1])) {
        append(result.original, left[start + i++], true);
      } else {
        append(result.suggested, right[start + j++], true);
      }
    }
  } else {
    append(result.original, left.slice(start, endLeft).join(""), true);
    append(result.suggested, right.slice(start, endRight).join(""), true);
  }
  common(left.slice(endLeft).join(""));
  const same = result.original.filter(run => !run.changed).map(run => run.text).join("");
  const longest = Math.max(original.trim().length, suggested.trim().length);
  return same.trim().length >= longest * 0.4 ? result : null;
}
