/** Bits only the website shows. */
import { useEffect, useState } from "react";
import { saveSetting, setting } from "./web/store.ts";

const RELEASES = "https://github.com/Succuby/corsaircast/releases/download/";

export const Bay = () => <a className="bay" href="/">Back to the Bay</a>;

export const Apps = () => (
  <p className="apps">
    <a href={`${RELEASES}v0.1.0/CorsairCast-Setup.exe`}>Get the Windows app</a>
    <a href={`${RELEASES}android-v0.1.0/CorsairCast.apk`}>Get the Android app</a>
  </p>
);

const ZOOMS = [70, 80, 90, 100, 115, 130, 150, 175];

/** Makes everything under the header bigger or smaller. The choice is remembered. */
export function Zoom() {
  const [zoom, setZoom] = useState(() => { const z = setting("zoom", 100); return ZOOMS.includes(z) ? z : 100; });
  useEffect(() => { document.documentElement.style.setProperty("--zoom", String(zoom / 100)); saveSetting("zoom", zoom); }, [zoom]);
  const at = ZOOMS.indexOf(zoom);
  return (
    <div className="zoom" role="group" aria-label="Page zoom">
      <button type="button" aria-label="Zoom out" title="Zoom out" disabled={at === 0} onClick={() => setZoom(ZOOMS[at - 1])}>−</button>
      <button type="button" className="reset" aria-label={`Zoom ${zoom}%. Back to 100%`} title="Back to 100%" onClick={() => setZoom(100)}>{zoom}%</button>
      <button type="button" aria-label="Zoom in" title="Zoom in" disabled={at === ZOOMS.length - 1} onClick={() => setZoom(ZOOMS[at + 1])}>+</button>
    </div>
  );
}

const PICTURES = [["fit", "Whole picture"], ["fill", "Fill the screen"], ["125", "Zoom 125%"], ["150", "Zoom 150%"], ["stretch", "Stretch"]];

/** How the video sits on the screen. Styled in web.css. */
export function Picture() {
  const [picture, setPicture] = useState(() => { const p = setting("picture", "fit"); return PICTURES.some(([id]) => id === p) ? p : "fit"; });
  useEffect(() => { document.documentElement.dataset.picture = picture; saveSetting("picture", picture); }, [picture]);
  return (
    <label>Picture
      <select value={picture} onChange={(e) => setPicture(e.target.value)}>
        {PICTURES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  );
}
