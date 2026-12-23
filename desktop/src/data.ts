import { invoke } from "./bridge";

/** Website only: browsers may not open it, the Windows and Android apps can. */
export const APP_ONLY = 0;
export const DEAD = 1;
export const UNCHECKED = 2;
export const SLOW = 3;

export interface Item {
  key: string;
  name: string;
  country: string | null;
  languages: string[];
  genres: string[];
  logo: string | null;
  quality: number;
  status: number;
  favourite: boolean;
  watched: number | null;
  /** Position on screen. Channels found while browsing go to the end of a row. */
  order: number;
}
export interface Loaded {
  items: Item[];
  languages: Record<string, string>;
  countries: Record<string, string>;
  chosen: string[];
  volume: number;
  offline: boolean;
  /** Android and phones on the website, on mobile data: checking waits for the owner's OK. */
  metered?: boolean;
}
export interface StatusUpdate { changed: [string, number][]; offline: boolean; metered?: boolean }
export interface PlayerStatus { idle: boolean; position: number | null; height: number | null }

export const GENRES: [id: string, label: string][] = [
  ["news", "News"], ["movies", "Movies"], ["drama", "Drama and series"], ["scifi", "Sci-Fi"],
  ["sports", "Sports"], ["documentary", "Documentary"], ["kids", "Kids"], ["music", "Music"],
  ["entertainment", "Entertainment"], ["comedy", "Comedy"], ["family", "Family"], ["classic", "Classics"],
  ["culture", "Culture"], ["learning", "Science and learning"], ["lifestyle", "Lifestyle"],
  ["business", "Business"], ["weather", "Weather"], ["public", "Public affairs"],
  ["religious", "Religious"], ["shop", "Shopping"], ["general", "General"], ["other", "More channels"],
];

export const isLive = (i: Item) => i.status >= SLOW;

export async function load(): Promise<Loaded> {
  const d = await invoke<Loaded>("load");
  // Sharper pictures first, then by name.
  const tier = (i: Item) => (i.quality >= 720 ? 0 : 1);
  d.items.sort((a, b) => tier(a) - tier(b) || a.name.localeCompare(b.name));
  d.items.forEach((i, n) => (i.order = n));
  return d;
}
