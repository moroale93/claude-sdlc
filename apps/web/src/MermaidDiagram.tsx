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
      theme: "base",
      fontFamily: "inherit",
      // Matches the app: soft indigo boxes, slate lines and text.
      themeVariables: {
        primaryColor: "#eef2ff",
        primaryBorderColor: "#a5b4fc",
        primaryTextColor: "#1e293b",
        secondaryColor: "#f0fdf4",
        secondaryBorderColor: "#86efac",
        tertiaryColor: "#f8fafc",
        tertiaryBorderColor: "#cbd5e1",
        lineColor: "#94a3b8",
        textColor: "#334155",
        noteBkgColor: "#fffbeb",
        noteBorderColor: "#fcd34d",
        actorBkg: "#eef2ff",
        actorBorder: "#a5b4fc",
        fontSize: "14px",
      },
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
        className="overflow-x-auto rounded-xl bg-slate-50/70 p-5 ring-1 ring-slate-200 [&_svg]:mx-auto [&_svg]:h-auto"
        // Mermaid's own output, generated with securityLevel "strict".
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    );
  }
  return (
    <div className="space-y-1">
      <pre className="overflow-x-auto rounded-xl bg-slate-900 px-4 py-3.5 font-mono text-[13px] text-slate-100">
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
