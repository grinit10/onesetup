/**
 * Lightweight unified-diff viewer for previewing pending file changes before syncing or switching
 * agents.
 *
 * Highlights added lines (`+`) in green and removed lines (`-`) in red while keeping diff headers
 * (`---`, `+++`, `@@`, `diff `) muted so file headers are not mistaken for content additions or
 * deletions.
 */

/**
 * Picks the Tailwind text/background class for a single line of a unified diff.
 *
 * @param line - One line from a unified diff string.
 * @returns CSS class names for diff header, addition, deletion, or context lines.
 */
function lineColor(line: string): string {
  // Check headers before `+` / `-` because `+++` and `---` also start with those characters.
  if (/^(?:\+\+\+|---|@@|diff )/.test(line)) return 'text-muted-foreground';
  if (line.startsWith('+')) return 'bg-success/10 text-success';
  if (line.startsWith('-')) return 'bg-destructive/10 text-destructive';
  return 'text-muted-foreground';
}

/**
 * Renders a unified diff block with line-by-line color coding.
 *
 * @param props.diff - Unified diff text, as produced by `onesetup sync --diff`.
 *
 * @example
 * ```tsx
 * <DiffView diff={'--- a/AGENTS.md\n+++ b/AGENTS.md\n@@ -1 +1 @@\n-old\n+new'} />
 * ```
 */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="mono whitespace-pre-wrap break-words text-[11px] leading-relaxed">
      {diff.split('\n').map((line, i) => (
        <div key={i} className={lineColor(line)}>
          {/* Render a space for blank lines so the row keeps its line height. */}
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}
