import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { invoke, listen, WEB } from "./bridge";
import { Grid, Logo, Row, StatusText } from "./Channels";
import { APP_ONLY, GENRES, isLive, type Item, load, type Loaded, type StatusUpdate, UNCHECKED, DEAD } from "./data";
import Languages from "./Languages";
import Player from "./Player";
import { Apps, Bay, Zoom } from "./Site";

const byOrder = (a: Item, b: Item) => a.order - b.order;

export default function App() {
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [country, setCountry] = useState("");
  const [quality, setQuality] = useState(0);
  const [genre, setGenre] = useState("");
  const [unchecked, setUnchecked] = useState(false);
  const [playing, setPlaying] = useState<string | null>(null);
  const counter = useRef(1e6);
  const saveVolume = useRef(0);
  const main = useRef<HTMLElement>(null);

  const reload = useCallback(() => load().then(setData, (e) => setError(String(e))), []);
  useEffect(() => {
    const off = [
      listen<string | null>("catalog", (problem) => {
        setError(problem ?? "");
        if (!problem) reload();
      }),
      listen<StatusUpdate>("status", (p) => setData((d) => {
        if (!d) return d;
        const changed = new Map(p.changed);
        const items = !changed.size ? d.items : d.items.map((i) => {
          const status = changed.get(i.key);
          if (status === undefined || status === i.status) return i;
          return { ...i, status, order: isLive(i) ? i.order : counter.current++ };
        });
        return { ...d, items, offline: p.offline, metered: p.metered };
      })),
    ];
    reload();
    return () => { off.forEach((stop) => stop()); };
  }, [reload]);

  const edit = useCallback((key: string, change: Partial<Item>) =>
    setData((d) => d && { ...d, items: d.items.map((i) => (i.key === key ? { ...i, ...change } : i)) }), []);
  const play = useCallback((i: Item) => { setPlaying(i.key); edit(i.key, { watched: Date.now() / 1000 }); }, [edit]);
  const favourite = useCallback((i: Item) => {
    edit(i.key, { favourite: !i.favourite });
    invoke("set_favourite", { key: i.key, on: !i.favourite });
  }, [edit]);
  const close = useCallback(() => setPlaying(null), []);
  const volume = useCallback((v: number) => {
    setData((d) => d && { ...d, volume: v });
    clearTimeout(saveVolume.current);
    saveVolume.current = window.setTimeout(() => invoke("set_volume", { volume: v }), 40);
  }, []);
  const choose = (languages: string[]) => {
    setData((d) => d && { ...d, chosen: languages });
    invoke("set_languages", { languages });
  };

  const items = data?.items;
  const chosen = data?.chosen;
  const inLanguage = useMemo(() => {
    if (!items || !chosen) return [];
    const want = new Set(chosen);
    return want.size ? items.filter((i) => i.languages.some((l) => want.has(l))) : items;
  }, [items, chosen]);
  const visible = useMemo(
    () => inLanguage.filter((i) => isLive(i) || (unchecked && i.status <= UNCHECKED && i.status !== DEAD)).sort(byOrder),
    [inLanguage, unchecked],
  );
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items ?? []) if (isLive(i)) for (const l of i.languages) m.set(l, (m.get(l) ?? 0) + 1);
    return m;
  }, [items]);
  const words = useDeferredValue(query).trim().toLowerCase();
  const filtering = Boolean(words || country || quality || genre);
  const found = useMemo(() => !filtering || !data ? [] : visible.filter((i) =>
    (!country || i.country === country) && i.quality >= quality && (!genre || i.genres.includes(genre)) &&
    (!words || `${i.name} ${data.countries[i.country ?? ""] ?? ""} ${i.languages.map((l) => data.languages[l] ?? "").join(" ")}`.toLowerCase().includes(words)),
  ), [visible, filtering, words, country, quality, genre, data]);
  const rows = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const i of visible) for (const g of i.genres) { const r = m.get(g); if (r) r.push(i); else m.set(g, [i]); }
    return m;
  }, [visible]);
  // Your own lists ignore the language choice and keep channels that are offline today.
  const favourites = useMemo(() => (items ?? []).filter((i) => i.favourite).sort(byOrder), [items]);
  const recent = useMemo(() => (items ?? []).filter((i) => i.watched).sort((a, b) => b.watched! - a.watched!).slice(0, 20), [items]);
  // One featured channel per day, kept while it stays live.
  const heroKey = useRef("");
  const hero = useMemo(() => {
    const kept = visible.find((i) => i.key === heroKey.current && isLive(i));
    if (kept) return kept;
    const good = visible.filter((i) => isLive(i) && i.logo && i.quality >= 720 && i.genres.some((g) => g === "news" || g === "documentary" || g === "movies"));
    const pick = good[Math.floor(Date.now() / 864e5) % (good.length || 1)] ?? visible.find(isLive);
    heroKey.current = pick?.key ?? "";
    return pick;
  }, [visible]);

  useEffect(() => { main.current?.scrollTo(0, 0); main.current?.parentElement?.scrollTo(0, 0); }, [filtering, genre]);

  const clear = () => { setQuery(""); setCountry(""); setQuality(0); setGenre(""); };
  // Android's back button. The player handles it itself while it is open.
  useEffect(() => listen("back", () => {
    if (playing) return;
    if (filtering) clear(); else invoke("leave");
  }), [playing, filtering]);

  // On the website, the browser's own Back button closes the player.
  const open = playing !== null;
  useEffect(() => {
    if (!WEB || !open) return;
    history.pushState({ player: true }, "");
    window.addEventListener("popstate", close);
    return () => {
      window.removeEventListener("popstate", close);
      if (history.state?.player) history.back();
    };
  }, [open, close]);

  if (!data || !data.items.length) {
    return (
      <div className="welcome">
        <p className="brand">CorsairCast{WEB && <Bay />}</p>
        {error
          ? <div role="alert"><h1>The channel list did not load</h1><p>Check your internet connection. CorsairCast tries again every minute.</p>
              <p className="detail">{error}</p>
              <button type="button" className="main" onClick={() => { setError(""); invoke("refresh").catch(() => {}); }}>Try again now</button></div>
          : <div role="status"><h1>Getting the channel list</h1><p>This happens on the first start and takes up to a minute.</p></div>}
      </div>
    );
  }

  const now = playing ? data.items.find((i) => i.key === playing) : undefined;
  const appOnly = inLanguage.filter((i) => i.status === APP_ONLY).length;
  const total = inLanguage.length - appOnly;
  const checked = total - inLanguage.filter((i) => i.status === UNCHECKED).length;
  const live = inLanguage.filter(isLive).length;
  const list = { countries: data.countries, onPlay: play, onFavourite: favourite };
  const label = GENRES.find(([g]) => g === genre)?.[1];

  return (
    <>
      <div className="browse" inert={Boolean(now)} hidden={Boolean(now)}>
        <header className="top">
          <button type="button" className="brand" onClick={clear}>CorsairCast</button>
          {WEB && <Bay />}
          {WEB && <Zoom />}
          <input type="search" placeholder="Search channels, countries, languages" aria-label="Search channels"
            value={query} onChange={(e) => setQuery(e.target.value)} />
          <Languages names={data.languages} counts={counts} chosen={data.chosen} onChange={choose} />
          <select aria-label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
            <option value="">All countries</option>
            {Object.entries(data.countries).sort((a, b) => a[1].localeCompare(b[1])).map(([c, n]) => <option key={c} value={c}>{n}</option>)}
          </select>
          <select aria-label="Picture quality" value={quality} onChange={(e) => setQuality(Number(e.target.value))}>
            <option value={0}>Any quality</option><option value={720}>720p or better</option><option value={1080}>1080p or better</option>
          </select>
        </header>

        <main ref={main}>
          <div className="check">
            <p role="status">{data.offline ? "No internet connection. Checking is paused."
              : data.metered && checked < total ? `${WEB ? "Checking every channel can download 0.6 GB or more, so on phones it waits for your OK." : "You are on mobile data, so checking is paused."} ${live.toLocaleString()} live channels known.`
              : checked < total ? `${live.toLocaleString()} live so far. Checked ${checked.toLocaleString()} of ${total.toLocaleString()} channels.`
              : `${live.toLocaleString()} live channels. All ${total.toLocaleString()} checked.`}</p>
            {data.metered && checked < total && <button type="button" onClick={() => invoke("allow_mobile_data")}>{WEB ? "Start checking" : "Check on mobile data"}</button>}
            {checked < total && <progress max={total} value={checked} aria-label="Channels checked" />}
            <label><input type="checkbox" checked={unchecked} onChange={(e) => setUnchecked(e.target.checked)} /> Show channels not checked yet{WEB && " or app only"}</label>
          </div>

          {filtering ? (
            <section className="results">
              <header>
                <h1>{label && !words ? label : "Results"}</h1>
                <span className="count">{found.length.toLocaleString()}</span>
                <button type="button" className="plain" onClick={clear}>Clear filters</button>
              </header>
              {found.length ? <Grid key={`${words}|${country}|${quality}|${genre}|${data.chosen}`} items={found} {...list} />
                : <p className="empty">No live channel matches. {checked < total ? "Checking is still running, so more may appear." : "Try fewer filters or another language."}</p>}
            </section>
          ) : (
            <>
              {hero && (
                <section className="hero">
                  <div>
                    <StatusText status={hero.status} />
                    <h1>{hero.name}</h1>
                    <p>{[data.countries[hero.country ?? ""], hero.languages.map((l) => data.languages[l]).filter(Boolean).slice(0, 3).join(", "), hero.quality ? `${hero.quality}p` : ""].filter(Boolean).join(" · ")}</p>
                    <button type="button" className="main" onClick={() => play(hero)}>Watch live</button>
                    <button type="button" onClick={() => favourite(hero)}>{hero.favourite ? "Remove from favourites" : "Add to favourites"}</button>
                  </div>
                  <Logo key={hero.key} item={hero} />
                </section>
              )}
              {!hero && <p className="empty">{checked < total ? data.metered ? WEB ? "Pick your languages, then press Start checking to find live channels." : "Connect to Wi-Fi to find live channels, or allow checking on mobile data above." : "Looking for live channels. The first ones appear in a few seconds." : "No live channels in the languages you chose."}</p>}
              {favourites.length > 0 && <Row title="Favourites" items={favourites} {...list} />}
              {recent.length > 0 && <Row title="Watched recently" items={recent} {...list} />}
              {GENRES.map(([g, name]) => rows.has(g) && <Row key={g} title={name} items={rows.get(g)!} onAll={() => setGenre(g)} {...list} />)}
            </>
          )}
          {WEB && <footer className="about">
            <p>{appOnly > 0 && `${appOnly.toLocaleString()} more channels only play in the apps, because browsers may not open their streams.`}</p>
            <Apps />
            <p>Channel lists come from the community-run <a href="https://github.com/iptv-org">iptv-org</a> project. This site hosts and relays no video: your browser contacts each broadcaster directly, also while checking. Some channels only play in their own country. Your choices stay in this browser.</p>
          </footer>}
        </main>
      </div>
      {now && <Player item={now} volume={data.volume} onVolume={volume} onPlay={play} onFavourite={favourite} onClose={close}
        similar={visible.filter((i) => i.key !== now.key && isLive(i) && i.genres[0] === now.genres[0] && (!now.languages.length || i.languages.some((l) => now.languages.includes(l)))).slice(0, 5)} />}
    </>
  );
}
