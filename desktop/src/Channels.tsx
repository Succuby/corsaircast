import { memo, useEffect, useRef, useState } from "react";
import { APP_ONLY, DEAD, type Item, SLOW, UNCHECKED } from "./data";

export function Logo({ item }: { item: Item }) {
  const [broken, setBroken] = useState(false);
  const initials = item.name.split(/\s+/).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase();
  return (
    <span className="logo">
      {item.logo && !broken
        ? <img src={item.logo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
        : <span className="initials" aria-hidden="true">{initials}</span>}
    </span>
  );
}

export function StatusText({ status }: { status: number }) {
  const [kind, text] = status === SLOW ? ["slow", "Slow"] : status === DEAD ? ["off", "Offline"]
    : status === UNCHECKED ? ["off", "Not checked"] : status === APP_ONLY ? ["off", "App only"] : ["live", "Live"];
  return <span className={`status ${kind}`}>{text}</span>;
}

interface CardProps { item: Item; country?: string; onPlay: (i: Item) => void; onFavourite: (i: Item) => void }

export const Card = memo(function Card({ item, country, onPlay, onFavourite }: CardProps) {
  return (
    <div className="card">
      <button type="button" className="tune" onClick={() => onPlay(item)} title={item.name}>
        <Logo key={item.logo} item={item} />
        <strong>{item.name}</strong>
        <span className="facts">
          <StatusText status={item.status} />
          <span>{[country, item.quality ? `${item.quality}p` : ""].filter(Boolean).join(", ")}</span>
        </span>
      </button>
      <button type="button" className="fav" aria-pressed={item.favourite}
        aria-label={`${item.favourite ? "Remove" : "Add"} ${item.name} ${item.favourite ? "from" : "to"} favourites`}
        onClick={() => onFavourite(item)}>{item.favourite ? "★" : "☆"}</button>
    </div>
  );
});

interface ListProps {
  items: Item[];
  countries: Record<string, string>;
  onPlay: (i: Item) => void;
  onFavourite: (i: Item) => void;
}

const cards = ({ items, countries, onPlay, onFavourite }: ListProps, count: number) =>
  items.slice(0, count).map((i) => (
    <Card key={i.key} item={i} country={i.country ? countries[i.country] : undefined} onPlay={onPlay} onFavourite={onFavourite} />
  ));

/** One sideways row. Draws more cards only as you scroll towards them. */
export function Row({ title, onAll, ...list }: ListProps & { title: string; onAll?: () => void }) {
  const [count, setCount] = useState(16);
  const strip = useRef<HTMLDivElement>(null);
  const move = (dir: number) => strip.current?.scrollBy({ left: dir * strip.current.clientWidth * 0.85, behavior: "smooth" });
  return (
    <section className="row">
      <header>
        <h2>{title}</h2>
        <span className="count">{list.items.length.toLocaleString()}</span>
        {onAll && list.items.length > 6 && <button type="button" className="plain" onClick={onAll}>See all</button>}
        <span className="arrows">
          <button type="button" aria-label={`Scroll ${title} left`} onClick={() => move(-1)}>‹</button>
          <button type="button" aria-label={`Scroll ${title} right`} onClick={() => move(1)}>›</button>
        </span>
      </header>
      <div className="strip" ref={strip} onScroll={(e) => {
        const s = e.currentTarget;
        if (count < list.items.length && s.scrollLeft + s.clientWidth * 2 > s.scrollWidth) setCount(count + 24);
      }}>{cards(list, count)}</div>
    </section>
  );
}

export function Grid(list: ListProps) {
  const [count, setCount] = useState(80);
  const end = useRef<HTMLDivElement>(null);
  const more = count < list.items.length;
  useEffect(() => {
    if (!more || !end.current) return;
    const o = new IntersectionObserver((e) => { if (e[0].isIntersecting) setCount((c) => c + 80); }, { rootMargin: "800px" });
    o.observe(end.current);
    return () => o.disconnect();
  }, [more, count]);
  return <><div className="grid">{cards(list, count)}</div><div ref={end} /></>;
}
