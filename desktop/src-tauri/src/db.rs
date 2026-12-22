//! SQLite storage: channels, streams with their last check, favourites, settings.
use crate::catalog::{Catalog, Stream};
use rusqlite::{params, Connection, OptionalExtension, Result};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path};

/// Stored as numbers so MAX() picks the best stream of a channel.
pub const DEAD: i64 = 1;
// 2 = not checked yet, the column default
pub const SLOW: i64 = 3;
pub const LIVE: i64 = 4;

const HOUR: i64 = 3600;

pub struct Db(Connection);

#[derive(Serialize, Debug)]
pub struct Item {
    pub key: String,
    pub name: String,
    pub country: Option<String>,
    pub languages: Vec<String>,
    pub genres: Vec<String>,
    pub logo: Option<String>,
    pub quality: u32,
    pub status: i64,
    pub favourite: bool,
    pub watched: Option<i64>,
}

#[derive(Clone, Debug)]
pub struct Target {
    pub url: String,
    pub user_agent: Option<String>,
    pub referrer: Option<String>,
}

fn list(json: String) -> Vec<String> {
    serde_json::from_str(&json).unwrap_or_default()
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        let c = Connection::open(path)?;
        c.pragma_update(None, "journal_mode", "WAL")?;
        c.pragma_update(None, "synchronous", "NORMAL")?;
        Self::init(c)
    }

    fn init(c: Connection) -> Result<Self> {
        c.execute_batch(
            "CREATE TABLE IF NOT EXISTS channel(
               key TEXT PRIMARY KEY, name TEXT NOT NULL, country TEXT,
               languages TEXT NOT NULL, genres TEXT NOT NULL, logo TEXT) WITHOUT ROWID;
             CREATE TABLE IF NOT EXISTS stream(
               url TEXT PRIMARY KEY, key TEXT NOT NULL, quality INTEGER NOT NULL,
               user_agent TEXT, referrer TEXT,
               status INTEGER NOT NULL DEFAULT 2, ms INTEGER, checked_at INTEGER NOT NULL DEFAULT 0,
               fails INTEGER NOT NULL DEFAULT 0, shuffle INTEGER NOT NULL DEFAULT (random()),
               seen INTEGER NOT NULL);
             CREATE INDEX IF NOT EXISTS stream_key ON stream(key);
             CREATE TABLE IF NOT EXISTS favourite(key TEXT PRIMARY KEY);
             CREATE TABLE IF NOT EXISTS history(key TEXT PRIMARY KEY, at INTEGER NOT NULL);
             CREATE TABLE IF NOT EXISTS setting(k TEXT PRIMARY KEY, v TEXT NOT NULL);",
        )?;
        Ok(Db(c))
    }

    #[cfg(test)]
    pub fn memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    /// Replaces the channel list. Check results, favourites and history survive.
    pub fn store(&mut self, c: &Catalog, now: i64) -> Result<()> {
        let tx = self.0.transaction()?;
        tx.execute("DELETE FROM channel", [])?;
        {
            let mut q = tx.prepare("INSERT INTO channel VALUES(?1,?2,?3,?4,?5,?6)")?;
            for x in &c.channels {
                let json = |v: &Vec<String>| serde_json::to_string(v).unwrap_or_else(|_| "[]".into());
                q.execute(params![x.key, x.name, x.country, json(&x.languages), json(&x.genres), x.logo])?;
            }
            let mut q = tx.prepare(
                "INSERT INTO stream(url,key,quality,user_agent,referrer,seen) VALUES(?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(url) DO UPDATE SET key=excluded.key, quality=excluded.quality,
                   user_agent=excluded.user_agent, referrer=excluded.referrer, seen=excluded.seen",
            )?;
            for s in &c.streams {
                q.execute(params![s.url, s.key, s.quality, s.user_agent, s.referrer, now])?;
            }
        }
        tx.execute("DELETE FROM stream WHERE seen <> ?1", [now])?;
        for (k, v) in [
            ("languages_all", serde_json::to_string(&c.languages)),
            ("countries_all", serde_json::to_string(&c.countries)),
            ("catalog_at", Ok(now.to_string())),
        ] {
            tx.execute("INSERT OR REPLACE INTO setting VALUES(?1,?2)", params![k, v.unwrap_or_default()])?;
        }
        tx.commit()
    }

    pub fn setting(&self, k: &str) -> Option<String> {
        self.0.query_row("SELECT v FROM setting WHERE k=?1", [k], |r| r.get(0)).optional().ok().flatten()
    }
    pub fn set_setting(&self, k: &str, v: &str) -> Result<()> {
        self.0.execute("INSERT OR REPLACE INTO setting VALUES(?1,?2)", [k, v]).map(|_| ())
    }
    pub fn names(&self, k: &str) -> BTreeMap<String, String> {
        self.setting(k).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
    }
    pub fn chosen_languages(&self) -> Vec<String> {
        self.setting("languages").map(list).unwrap_or_default()
    }

    pub fn items(&self) -> Result<Vec<Item>> {
        let mut q = self.0.prepare(
            "SELECT c.key, c.name, c.country, c.languages, c.genres, c.logo,
                    MAX(s.quality), MAX(s.status), f.key IS NOT NULL, h.at
             FROM channel c JOIN stream s ON s.key=c.key
             LEFT JOIN favourite f ON f.key=c.key LEFT JOIN history h ON h.key=c.key
             GROUP BY c.key",
        )?;
        let rows = q.query_map([], |r| {
            Ok(Item {
                key: r.get(0)?,
                name: r.get(1)?,
                country: r.get(2)?,
                languages: list(r.get(3)?),
                genres: list(r.get(4)?),
                logo: r.get(5)?,
                quality: r.get(6)?,
                status: r.get(7)?,
                favourite: r.get(8)?,
                watched: r.get(9)?,
            })
        })?;
        rows.collect()
    }

    /// Streams that need a check: favourites first, then the chosen languages,
    /// then everything else in a random order so all genres fill evenly.
    pub fn due(&self, now: i64, limit: usize) -> Result<Vec<Target>> {
        let chosen = serde_json::to_string(&self.chosen_languages()).unwrap_or_else(|_| "[]".into());
        let mut q = self.0.prepare_cached(
            "SELECT s.url, s.user_agent, s.referrer FROM stream s JOIN channel c ON c.key=s.key
             WHERE s.checked_at <= ?1 - CASE
                 WHEN s.checked_at=0 THEN 0
                 WHEN s.status>=3 THEN ?2
                 WHEN s.fails<2 THEN ?3
                 ELSE ?4 END
             ORDER BY NOT EXISTS(SELECT 1 FROM favourite f WHERE f.key=s.key),
                      NOT EXISTS(SELECT 1 FROM json_each(c.languages) l WHERE l.value IN (SELECT value FROM json_each(?5))),
                      s.checked_at>0, s.shuffle
             LIMIT ?6",
        )?;
        let rows = q.query_map(params![now, 6 * HOUR, 2 * HOUR, 24 * HOUR, chosen, limit as i64], |r| {
            Ok(Target { url: r.get(0)?, user_agent: r.get(1)?, referrer: r.get(2)? })
        })?;
        rows.collect()
    }

    /// Saves check results (`None` = dead) and returns the channels' new status.
    pub fn record(&mut self, results: &[(String, Option<u32>)], slow_ms: u32, now: i64) -> Result<Vec<(String, i64)>> {
        let tx = self.0.transaction()?;
        let mut changed = BTreeMap::new();
        for (url, ms) in results {
            let status = match ms {
                None => DEAD,
                Some(ms) if *ms > slow_ms => SLOW,
                Some(_) => LIVE,
            };
            let key: Option<String> = tx
                .prepare_cached(
                    "UPDATE stream SET status=?2, ms=?3, checked_at=?4,
                       fails=CASE WHEN ?2=1 THEN fails+1 ELSE 0 END WHERE url=?1 RETURNING key",
                )?
                .query_row(params![url, status, ms, now], |r| r.get(0))
                .optional()?;
            if let Some(key) = key {
                let best = tx
                    .prepare_cached("SELECT MAX(status) FROM stream WHERE key=?1")?
                    .query_row([&key], |r| r.get(0))?;
                changed.insert(key, best);
            }
        }
        tx.commit()?;
        Ok(changed.into_iter().collect())
    }

    /// A channel's streams, the one most likely to work first.
    pub fn streams(&self, key: &str) -> Result<Vec<Stream>> {
        let mut q = self.0.prepare(
            "SELECT url,key,quality,user_agent,referrer FROM stream WHERE key=?1
             ORDER BY status DESC, quality DESC, ms",
        )?;
        let rows = q.query_map([key], |r| {
            Ok(Stream { url: r.get(0)?, key: r.get(1)?, quality: r.get(2)?, user_agent: r.get(3)?, referrer: r.get(4)? })
        })?;
        rows.collect()
    }

    pub fn set_favourite(&self, key: &str, on: bool) -> Result<()> {
        let sql = if on { "INSERT OR IGNORE INTO favourite VALUES(?1)" } else { "DELETE FROM favourite WHERE key=?1" };
        self.0.execute(sql, [key]).map(|_| ())
    }
    pub fn watched(&self, key: &str, now: i64) -> Result<()> {
        self.0.execute("INSERT OR REPLACE INTO history VALUES(?1,?2)", params![key, now]).map(|_| ())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::catalog::Channel;

    fn catalog(langs: &[(&str, &str)]) -> Catalog {
        let mut c = Catalog::default();
        for (k, l) in langs {
            c.channels.push(Channel {
                key: k.to_string(), name: k.to_string(), country: None, languages: vec![l.to_string()],
                genres: vec!["news".into()], logo: None,
            });
            for n in 1..=2 {
                c.streams.push(Stream {
                    url: format!("https://{k}.example/{n}"), key: k.to_string(), quality: 360 * n,
                    user_agent: None, referrer: None,
                });
            }
        }
        c
    }

    #[test]
    fn checks_order_and_repeat() {
        let mut db = Db::memory();
        db.store(&catalog(&[("a", "eng"), ("b", "ron"), ("c", "fra")]), 1000).unwrap();
        db.set_setting("languages", r#"["ron"]"#).unwrap();
        db.set_favourite("c", true).unwrap();
        let hosts: Vec<_> = db.due(1000, 9).unwrap().iter().map(|t| t.url[8..9].to_string()).collect();
        assert_eq!(hosts, ["c", "c", "b", "b", "a", "a"]);

        let ch = db.record(&[("https://a.example/1".into(), Some(9000)), ("https://a.example/2".into(), None)], 5000, 2000).unwrap();
        assert_eq!(ch, [("a".to_string(), SLOW)]);
        assert_eq!(db.due(2001, 9).unwrap().len(), 4);
        assert_eq!(db.due(2000 + 2 * HOUR, 9).unwrap().len(), 5); // failed once: soon
        assert_eq!(db.due(2000 + 6 * HOUR, 9).unwrap().len(), 6); // was live: later
        assert_eq!(db.streams("a").unwrap()[0].url, "https://a.example/1");
    }

    #[test]
    fn refresh_keeps_results_and_drops_removed() {
        let mut db = Db::memory();
        db.store(&catalog(&[("a", "eng"), ("b", "ron")]), 1000).unwrap();
        db.record(&[("https://a.example/1".into(), Some(100))], 5000, 1500).unwrap();
        db.set_favourite("a", true).unwrap();
        db.store(&catalog(&[("a", "eng")]), 2000).unwrap();
        let items = db.items().unwrap();
        assert_eq!(items.len(), 1);
        assert!(items[0].favourite);
        assert_eq!((items[0].status, items[0].quality), (LIVE, 720));
    }
}
