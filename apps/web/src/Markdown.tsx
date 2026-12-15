import type { ReactNode } from "react";
import { MermaidDiagram } from "./MermaidDiagram";

/**
 * Minimal markdown renderer for agent documents: headings, paragraphs, lists, fenced code,
 * tables, quotes, **bold**, `code`, [links](url) and ```mermaid diagrams. It builds React
 * elements only (no raw HTML), so agent output cannot inject markup. Diagrams are the one
 * exception: Mermaid draws them as SVG in its strict, sanitizing mode.
 */
export function Markdown({ source }: { source: string }) {
  return (
    <div className="space-y-4 text-[15px] leading-7 text-slate-700">{renderBlocks(source)}</div>
  );
}

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  let key = 0;
  while ((match = re.exec(text))) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    if (token.startsWith("**")) {
      out.push(
        <strong key={key++} className="font-semibold text-slate-900">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("`")) {
      out.push(
        <code
          key={key++}
          className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-[0.82em] text-slate-800 ring-1 ring-slate-200/70"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const [, label, href] = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token) ?? [];
      const safe = href && /^https?:\/\//.test(href);
      out.push(
        safe ? (
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-brand-700 underline decoration-brand-300 underline-offset-2 hover:decoration-brand-600"
          >
            {label}
          </a>
        ) : (
          <span key={key++} className="font-medium text-brand-800">
            {label}
          </span>
        ),
      );
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const cells = (row: string) =>
  row
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const LIST_ITEM = /^\s*([-*]|\d+\.)\s+(.*)$/;

function renderBlocks(source: string): ReactNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.startsWith("```")) {
      const lang = line.slice(3).trim().toLowerCase();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i]!.startsWith("```")) body.push(lines[i++]!);
      i++;
      if (lang === "mermaid") {
        blocks.push(<MermaidDiagram key={key++} source={body.join("\n")} />);
        continue;
      }
      blocks.push(
        <pre
          key={key++}
          className="overflow-x-auto rounded-xl bg-slate-900 px-4 py-3.5 font-mono text-[13px] leading-relaxed text-slate-100"
        >
          {body.join("\n")}
        </pre>,
      );
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1]!.length;
      const cls = [
        "",
        "text-[26px] leading-tight font-semibold tracking-tight text-slate-900 first:mt-0",
        "mt-8 border-b border-slate-100 pb-2 text-lg font-semibold tracking-tight text-slate-900 first:mt-0",
        "mt-6 text-[15px] font-semibold text-slate-900",
        "mt-4 text-sm font-semibold text-slate-800",
      ][level];
      blocks.push(
        <div key={key++} role="heading" aria-level={level} className={cls}>
          {inline(heading[2]!)}
        </div>,
      );
      i++;
      continue;
    }

    if (TABLE_ROW.test(line) && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      const head = cells(line);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && TABLE_ROW.test(lines[i]!)) rows.push(cells(lines[i++]!));
      blocks.push(
        <div key={key++} className="overflow-x-auto rounded-xl ring-1 ring-slate-200">
          <table className="w-full border-collapse text-[13px] leading-relaxed">
            <thead>
              <tr>
                {head.map((h, j) => (
                  <th
                    key={j}
                    className="border-b border-slate-200 bg-slate-50 px-3 py-2 text-left font-semibold text-slate-900"
                  >
                    {inline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} className="border-t border-slate-100 first:border-t-0">
                  {r.map((c, j) => (
                    <td key={j} className="px-3 py-2 align-top">
                      {inline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    if (LIST_ITEM.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && LIST_ITEM.test(lines[i]!)) {
        items.push(LIST_ITEM.exec(lines[i]!)![2]!);
        i++;
        // Continuation lines of the same item.
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !LIST_ITEM.test(lines[i]!)) {
          items[items.length - 1] += ` ${lines[i]!.trim()}`;
          i++;
        }
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List
          key={key++}
          className={`space-y-1.5 pl-6 marker:text-slate-400 ${ordered ? "list-decimal" : "list-disc"}`}
        >
          {items.map((it, j) => (
            <li key={j}>{inline(it)}</li>
          ))}
        </List>,
      );
      continue;
    }

    if (line.startsWith(">")) {
      const quote: string[] = [];
      while (i < lines.length && lines[i]!.startsWith(">")) {
        quote.push(lines[i++]!.replace(/^>\s?/, ""));
      }
      blocks.push(
        <blockquote
          key={key++}
          className="rounded-r-lg border-l-4 border-brand-300 bg-brand-50/50 py-2 pr-4 pl-4 text-slate-600"
        >
          {inline(quote.join(" "))}
        </blockquote>,
      );
      continue;
    }

    if (!line.trim()) {
      i++;
      continue;
    }

    // The first line always belongs to the paragraph (e.g. a lone "| row |" without a header).
    const para: string[] = [lines[i++]!];
    while (
      i < lines.length &&
      lines[i]!.trim() &&
      !/^(#{1,4}\s|```|>)/.test(lines[i]!) &&
      !LIST_ITEM.test(lines[i]!) &&
      !TABLE_ROW.test(lines[i]!)
    ) {
      para.push(lines[i++]!);
    }
    blocks.push(<p key={key++}>{inline(para.join(" "))}</p>);
  }
  return blocks;
}
