import { useEffect, useMemo, useRef, useState } from "react";

interface Props {
  names: Record<string, string>;
  counts: Map<string, number>;
  chosen: string[];
  onChange: (languages: string[]) => void;
}

export default function Languages({ names, counts, chosen, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);

  // Order is fixed while the list is open, so entries don't move under the mouse.
  const sorted = useMemo(
    () => Object.keys(names).sort((a, b) =>
      Number(chosen.includes(b)) - Number(chosen.includes(a)) ||
      (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || names[a].localeCompare(names[b])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, names],
  );
  const shown = sorted.filter((c) => names[c].toLowerCase().includes(query.trim().toLowerCase()));
  const label = !chosen.length ? "All languages"
    : chosen.length <= 2 ? chosen.map((c) => names[c] ?? c).join(", ")
    : `${chosen.length} languages`;

  return (
    <div className="languages" ref={box} onKeyDown={(e) => {
      if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); button.current?.focus(); }
    }}>
      <button ref={button} type="button" className="picker" aria-expanded={open} aria-haspopup="dialog"
        onClick={() => { setOpen(!open); setQuery(""); }}>{label}</button>
      {open && (
        <div className="popover" role="dialog" aria-label="Choose languages">
          <input autoFocus type="search" placeholder="Find a language" aria-label="Find a language"
            value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="button" className="plain" disabled={!chosen.length} onClick={() => onChange([])}>
            Show all languages
          </button>
          <ul>
            {shown.map((c) => (
              <li key={c}>
                <label>
                  <input type="checkbox" checked={chosen.includes(c)}
                    onChange={(e) => onChange(e.target.checked ? [...chosen, c] : chosen.filter((x) => x !== c))} />
                  <span>{names[c]}</span>
                  <small>{counts.get(c) ?? 0} live</small>
                </label>
              </li>
            ))}
            {!shown.length && <li className="none">No language matches that.</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
