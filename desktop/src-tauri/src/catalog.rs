//! Downloads the iptv-org lists and joins them into the channels we show.
use crate::net::is_public_url;
use serde::{de::DeserializeOwned, Deserialize};
use std::collections::{BTreeMap, HashMap, HashSet};

const API: &str = "https://iptv-org.github.io/api/";

#[derive(Deserialize)]
struct ApiChannel {
    id: String,
    name: String,
    country: Option<String>,
    #[serde(default)]
    categories: Vec<String>,
    #[serde(default)]
    is_nsfw: bool,
}
#[derive(Deserialize)]
struct ApiStream {
    channel: Option<String>,
    feed: Option<String>,
    url: String,
    quality: Option<String>,
    user_agent: Option<String>,
    referrer: Option<String>,
}
#[derive(Deserialize)]
struct ApiFeed {
    channel: String,
    id: String,
    name: String,
    #[serde(default)]
    is_main: bool,
    #[serde(default)]
    languages: Vec<String>,
}
#[derive(Deserialize)]
struct ApiLogo {
    channel: String,
    feed: Option<String>,
    #[serde(default)]
    in_use: bool,
    #[serde(default)]
    width: f64,
    url: String,
}
#[derive(Deserialize)]
struct ApiBlocked {
    channel: String,
}
#[derive(Deserialize)]
struct ApiName {
    code: String,
    name: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Channel {
    pub key: String,
    pub name: String,
    pub country: Option<String>,
    pub languages: Vec<String>,
    pub genres: Vec<String>,
    pub logo: Option<String>,
}
#[derive(Debug, Clone, PartialEq)]
pub struct Stream {
    pub url: String,
    pub key: String,
    pub quality: u32,
    pub user_agent: Option<String>,
    pub referrer: Option<String>,
}
#[derive(Default)]
pub struct Catalog {
    pub channels: Vec<Channel>,
    pub streams: Vec<Stream>,
    pub languages: BTreeMap<String, String>,
    pub countries: BTreeMap<String, String>,
}

async fn get<T: DeserializeOwned>(client: &reqwest::Client, name: &str) -> Result<T, String> {
    let text = |e: reqwest::Error| format!("{name}: {}", e.without_url());
    client
        .get(format!("{API}{name}.json"))
        .timeout(std::time::Duration::from_secs(120))
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(text)?
        .json()
        .await
        .map_err(text)
}

pub async fn download(client: &reqwest::Client) -> Result<Catalog, String> {
    let (channels, streams, feeds, logos, blocked, languages, countries) = tokio::try_join!(
        get::<Vec<ApiChannel>>(client, "channels"),
        get::<Vec<ApiStream>>(client, "streams"),
        get::<Vec<ApiFeed>>(client, "feeds"),
        get::<Vec<ApiLogo>>(client, "logos"),
        get::<Vec<ApiBlocked>>(client, "blocklist"),
        get::<Vec<ApiName>>(client, "languages"),
        get::<Vec<ApiName>>(client, "countries"),
    )?;
    let mut c = join(channels, streams, feeds, logos, blocked);
    if c.channels.is_empty() {
        return Err("the channel list came back empty".into());
    }
    let used_l: HashSet<&String> = c.channels.iter().flat_map(|x| &x.languages).collect();
    let used_c: HashSet<&String> = c.channels.iter().filter_map(|x| x.country.as_ref()).collect();
    let languages = languages.into_iter().filter(|x| used_l.contains(&x.code)).map(|x| (x.code, x.name)).collect();
    let countries = countries.into_iter().filter(|x| used_c.contains(&x.code)).map(|x| (x.code, x.name)).collect();
    c.languages = languages;
    c.countries = countries;
    Ok(c)
}

fn quality(q: Option<&str>) -> u32 {
    q.and_then(|q| q.trim_end_matches(['p', 'i']).parse().ok()).unwrap_or(0)
}

/// Feed names that only describe picture quality, not a different programme.
fn is_quality_name(name: &str) -> bool {
    matches!(name.to_ascii_uppercase().as_str(), "SD" | "HD" | "FHD" | "UHD" | "4K")
}

fn genres(name: &str, categories: &[String]) -> Vec<String> {
    let lower = name.to_lowercase();
    let has = |words: &[&str]| words.iter().any(|w| lower.contains(w));
    let mut out: Vec<&str> = Vec::new();
    // iptv-org has no science fiction or drama category, so names decide.
    if has(&[
        "sci-fi", "scifi", "sci fi", "syfy", "science fiction", "ciencia ficci", "star trek", "stargate",
        "doctor who", "twilight zone", "outer limits", "battlestar", "farscape", "andromeda", "babylon 5",
    ]) {
        out.push("scifi");
    }
    if has(&["drama", "novela", "telenovel"]) {
        out.push("drama");
    }
    for c in categories {
        out.push(match c.as_str() {
            "series" => "drama",
            "animation" | "kids" => "kids",
            "science" | "education" => "learning",
            "cooking" | "travel" | "outdoor" | "auto" | "relax" | "lifestyle" => "lifestyle",
            "legislative" | "public" => "public",
            "news" | "movies" | "sports" | "documentary" | "music" | "entertainment" | "comedy" | "family"
            | "culture" | "classic" | "business" | "religious" | "weather" | "shop" | "general" => c,
            _ => continue,
        });
    }
    if out.is_empty() {
        out.push("other");
    }
    let mut seen = HashSet::new();
    out.into_iter().filter(|g| seen.insert(*g)).map(String::from).collect()
}

fn join(
    channels: Vec<ApiChannel>,
    streams: Vec<ApiStream>,
    feeds: Vec<ApiFeed>,
    logos: Vec<ApiLogo>,
    blocked: Vec<ApiBlocked>,
) -> Catalog {
    let blocked: HashSet<String> = blocked.into_iter().map(|b| b.channel).collect();
    let channels: HashMap<String, ApiChannel> = channels
        .into_iter()
        .filter(|c| !c.is_nsfw && !blocked.contains(&c.id) && !c.categories.iter().any(|x| x == "xxx"))
        .map(|c| (c.id.clone(), c))
        .collect();
    let mut main: HashMap<&str, &ApiFeed> = HashMap::new();
    let mut by_id: HashMap<(&str, &str), &ApiFeed> = HashMap::new();
    for f in &feeds {
        by_id.insert((&f.channel, &f.id), f);
        if f.is_main {
            main.insert(&f.channel, f);
        }
    }
    // Best logo per channel and per feed: one in use first, then the widest.
    let mut logo: HashMap<(&str, Option<&str>), &ApiLogo> = HashMap::new();
    for l in logos.iter().filter(|l| l.url.starts_with("http")) {
        let slot = logo.entry((&l.channel, l.feed.as_deref())).or_insert(l);
        if (l.in_use, l.width) > (slot.in_use, slot.width) {
            *slot = l;
        }
    }

    let mut out: BTreeMap<String, Channel> = BTreeMap::new();
    let mut out_streams = Vec::new();
    let mut seen = HashSet::new();
    for s in streams {
        // Streams not tied to a channel have no language, genre or safety flag.
        let Some(c) = s.channel.as_ref().and_then(|id| channels.get(id)) else { continue };
        if !reqwest::Url::parse(&s.url).is_ok_and(|u| is_public_url(&u)) || !seen.insert(s.url.clone()) {
            continue;
        }
        let main_feed = main.get(c.id.as_str()).copied();
        let feed = s.feed.as_ref().and_then(|f| by_id.get(&(c.id.as_str(), f.as_str())).copied()).or(main_feed);
        let same_as_main = match (feed, main_feed) {
            (Some(f), Some(m)) => f.is_main || (is_quality_name(&f.name) && f.languages == m.languages),
            _ => true,
        };
        let key = match feed {
            Some(f) if !same_as_main => format!("{}@{}", c.id, f.id),
            _ => c.id.clone(),
        };
        out.entry(key.clone()).or_insert_with(|| {
            let feed_id = feed.map(|f| f.id.as_str());
            Channel {
                key: key.clone(),
                name: match feed {
                    Some(f) if !same_as_main => format!("{} ({})", c.name, f.name),
                    _ => c.name.clone(),
                },
                country: c.country.clone(),
                languages: feed.map(|f| f.languages.clone()).unwrap_or_default(),
                genres: genres(&c.name, &c.categories),
                logo: logo
                    .get(&(c.id.as_str(), feed_id))
                    .or_else(|| logo.get(&(c.id.as_str(), None)))
                    .map(|l| l.url.clone()),
            }
        });
        let text = |v: Option<String>| v.filter(|v| !v.is_empty() && !v.contains(['\r', '\n']));
        out_streams.push(Stream {
            quality: quality(s.quality.as_deref()),
            user_agent: text(s.user_agent),
            referrer: text(s.referrer),
            url: s.url,
            key,
        });
    }
    Catalog { channels: out.into_values().collect(), streams: out_streams, ..Default::default() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{from_value, json};

    fn sample() -> Catalog {
        join(
            from_value(json!([
                {"id":"AJ.qa","name":"Al Jazeera","country":"QA","categories":["news"],"is_nsfw":false},
                {"id":"Bad.us","name":"Bad","country":"US","categories":[],"is_nsfw":true},
                {"id":"Blocked.us","name":"Blocked","country":"US","categories":[],"is_nsfw":false}
            ]))
            .unwrap(),
            from_value(json!([
                {"channel":"AJ.qa","feed":"Arabic","url":"https://a.example/1.m3u8","quality":"1080p","user_agent":null,"referrer":null},
                {"channel":"AJ.qa","feed":"English","url":"https://a.example/2.m3u8","quality":"720p","user_agent":"x","referrer":null},
                {"channel":"AJ.qa","feed":"SD","url":"https://a.example/3.m3u8","quality":"576i","user_agent":null,"referrer":null},
                {"channel":"AJ.qa","feed":"SD","url":"http://192.168.1.1/admin","quality":null,"user_agent":null,"referrer":null},
                {"channel":"Bad.us","feed":null,"url":"https://a.example/4.m3u8","quality":null,"user_agent":null,"referrer":null},
                {"channel":"Blocked.us","feed":null,"url":"https://a.example/5.m3u8","quality":null,"user_agent":null,"referrer":null},
                {"channel":null,"feed":null,"url":"https://a.example/6.m3u8","quality":null,"user_agent":null,"referrer":null}
            ]))
            .unwrap(),
            from_value(json!([
                {"channel":"AJ.qa","id":"Arabic","name":"Arabic","is_main":true,"languages":["ara"]},
                {"channel":"AJ.qa","id":"English","name":"English","is_main":false,"languages":["eng"]},
                {"channel":"AJ.qa","id":"SD","name":"SD","is_main":false,"languages":["ara"]}
            ]))
            .unwrap(),
            vec![],
            from_value(json!([{"channel":"Blocked.us"}])).unwrap(),
        )
    }

    #[test]
    fn languages_stay_with_their_feed() {
        let c = sample();
        assert_eq!(c.channels.len(), 2);
        assert_eq!((c.channels[0].name.as_str(), &c.channels[0].languages), ("Al Jazeera", &vec!["ara".to_string()]));
        assert_eq!(c.channels[1].key, "AJ.qa@English");
        assert_eq!(c.channels[1].languages, ["eng"]);
    }

    #[test]
    fn drops_adult_blocked_unlinked_and_private() {
        let c = sample();
        assert_eq!(c.streams.len(), 3);
        // a quality-only feed joins the main channel as a spare stream
        assert_eq!(c.streams.iter().filter(|s| s.key == "AJ.qa").count(), 2);
        assert_eq!(c.streams[2].quality, 576);
    }

    #[test]
    fn genre_rules() {
        assert_eq!(genres("SYFY", &["series".into()]), ["scifi", "drama"]);
        assert_eq!(genres("X", &["kids".into(), "animation".into()]), ["kids"]);
        assert_eq!(genres("X", &[]), ["other"]);
    }
}
