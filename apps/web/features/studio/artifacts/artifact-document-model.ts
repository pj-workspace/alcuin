/** The Canvas already renders the resource title; remove only a matching opening H1. */
export function artifactDocumentHeading(content: string, title: string) {
  const leading = /^(?:\uFEFF)?(?:[\t ]*\r?\n)*/.exec(content)?.[0].length ?? 0;
  const body = content.slice(leading);
  const atx = /^[\t ]{0,3}#[\t ]+([^\r\n]+)(?:\r?\n|$)/.exec(body);
  const setext = atx ? null : /^([^\r\n]+)\r?\n[ ]{0,3}=+[\t ]*(?:\r?\n|$)/.exec(body);
  const heading = atx ?? setext;
  if (!heading) return null;
  const headingTitle = atx ? heading[1]!.replace(/[\t ]+#+[\t ]*$/, "") : heading[1]!;
  const normalize = (value: string) => value.trim().replace(/\s+/g, " ");
  if (normalize(headingTitle) !== normalize(title)) return null;
  const start = leading + (atx ? /^[\t ]{0,3}#[\t ]+/.exec(heading[0])![0].length : 0) + headingTitle.length - headingTitle.trimStart().length;
  const remainder = body.slice(heading[0].length);
  const bodyStart = leading + heading[0].length + (/^\r?\n/.exec(remainder)?.[0].length ?? 0);
  return { start, end: start + headingTitle.trim().length, bodyStart };
}

export function artifactDocumentBody(content: string, title: string) {
  return content.slice(artifactDocumentHeading(content, title)?.bodyStart ?? 0);
}
