import { Fragment, type ReactNode } from "react";

/** Tiny, safe markdown: paragraphs, bullet and numbered lists, **bold**, `code`, ```blocks```. */
export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const lines = text.replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) code.push(lines[i++]!);
      i++;
      blocks.push(
        <pre key={blocks.length} className="md-code">
          {code.join("\n")}
        </pre>,
      );
      continue;
    }
    const list = line.match(/^\s*([-*]|\d+\.)\s+/);
    if (list) {
      const ordered = /\d/.test(list[1]!);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!))
        items.push(lines[i++]!.replace(/^\s*([-*]|\d+\.)\s+/, ""));
      const Tag = ordered ? "ol" : "ul";
      blocks.push(
        <Tag key={blocks.length}>
          {items.map((t, k) => (
            <li key={k}>{inline(t)}</li>
          ))}
        </Tag>,
      );
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !lines[i]!.startsWith("```") &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!)
    )
      para.push(lines[i++]!);
    const heading = para[0]!.match(/^#{1,4}\s+(.*)/);
    blocks.push(
      heading ? (
        <h4 key={blocks.length}>{inline(heading[1]!)}</h4>
      ) : (
        <p key={blocks.length}>{inline(para.join(" "))}</p>
      ),
    );
  }
  return <div className="md">{blocks}</div>;
}

function inline(s: string): ReactNode {
  const parts = s.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((p, k) =>
    p.startsWith("**") && p.endsWith("**") ? (
      <strong key={k}>{p.slice(2, -2)}</strong>
    ) : p.startsWith("`") && p.endsWith("`") ? (
      <code key={k}>{p.slice(1, -1)}</code>
    ) : (
      <Fragment key={k}>{p}</Fragment>
    ),
  );
}
