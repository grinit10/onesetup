function lineColor(line: string): string {
  if (/^(?:\+\+\+|---|@@|diff )/.test(line)) return 'text-[#8B97A8]';
  if (line.startsWith('+')) return 'bg-[#3FB68B]/10 text-[#7FD8B4]';
  if (line.startsWith('-')) return 'bg-[#E5484D]/10 text-[#F2A3A5]';
  return 'text-[#8B97A8]';
}

/** A unified diff, as `onesetup sync --diff` prints it. */
export function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="mono whitespace-pre-wrap break-words text-[11px] leading-relaxed">
      {diff.split('\n').map((line, i) => (
        <div key={i} className={lineColor(line)}>
          {line || ' '}
        </div>
      ))}
    </pre>
  );
}
