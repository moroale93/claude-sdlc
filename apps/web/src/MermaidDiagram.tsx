import { useEffect, useState } from "react";

type MermaidApi = typeof import("mermaid").default;

let loading: Promise<MermaidApi> | null = null;
let nextId = 0;

/** Loads Mermaid on first use, so the main bundle stays small. */
function loadMermaid(): Promise<MermaidApi> {
  loading ??= import("mermaid").then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false,
      // Labels are sanitized and click handlers are off: agent output can't run scripts.
      securityLevel: "strict",
      theme: "neutral",
      fontFamily: "inherit",
    });
    return mermaid;
  });
  return loading;
}

/**
 * Renders a ```mermaid block from an agent document. Until it is ready, or when the diagram
 * doesn't parse, it shows the source as code.
 */
export function MermaidDiagram({ source }: { source: string }) {
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSvg(null);
    setError(null);
    loadMermaid()
      .then(async (mermaid) => {
        // Parse first: a failed render leaves an error graphic in the page.
        await mermaid.parse(source);
        const { svg } = await mermaid.render(`mermaid-${nextId++}`, source);
        if (!cancelled) setSvg(svg);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [source]);

  if (svg) {
    return (
      <figure
        className="overflow-x-auto rounded-md border border-zinc-200 bg-white p-3 [&_svg]:mx-auto [&_svg]:h-auto"
        // Mermaid's own output, generated with securityLevel "strict".
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }
  return (
    <div className="space-y-1">
      <pre className="overflow-x-auto rounded-md bg-zinc-900 p-3 font-mono text-xs text-zinc-100">
        {source}
      </pre>
      {error && (
        <p className="text-xs text-amber-700">
          This diagram could not be drawn: {error.split("\n")[0]}
        </p>
      )}
    </div>
  );
}
