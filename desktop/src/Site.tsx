/** Bits only the website shows. */
const RELEASES = "https://github.com/Succuby/corsaircast/releases/download/";

export const Bay = () => <a className="bay" href="/">Back to the Bay</a>;

export const Apps = () => (
  <p className="apps">
    <a href={`${RELEASES}v0.1.0/CorsairCast-Setup.exe`}>Get the Windows app</a>
    <a href={`${RELEASES}android-v0.1.0/CorsairCast.apk`}>Get the Android app</a>
  </p>
);
