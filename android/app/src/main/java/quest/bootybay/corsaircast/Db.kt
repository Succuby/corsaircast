package quest.bootybay.corsaircast

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject

const val DEAD = 1
const val SLOW = 3
const val LIVE = 4
const val SLOW_MS = 5000
private const val HOUR = 3600L

fun now() = System.currentTimeMillis() / 1000

class Target(val url: String, val userAgent: String?, val referrer: String?)

/** What decides when and in which order a stream is checked. */
// Less often than on Windows, to save data and battery.
class Check(val status: Int, val at: Long, val fails: Int, val shuffle: Int, val favourite: Boolean, val chosen: Boolean) {
    fun due(now: Long) = at == 0L || at <= now - (if (status != DEAD || fails > 1) 24 else 6) * HOUR
}

/** Favourites first, then the chosen languages, then everything else in a random order. */
val CHECK_ORDER: Comparator<Check> = compareBy({ !it.favourite }, { !it.chosen }, { it.at > 0 }, { it.shuffle })

private fun Cursor.text(i: Int): String? = if (isNull(i)) null else getString(i)
private inline fun <T> Cursor.all(make: (Cursor) -> T): List<T> = use { val out = ArrayList<T>(count); while (moveToNext()) out.add(make(this)); out }
private inline fun <T> SQLiteDatabase.write(work: () -> T): T {
    beginTransactionNonExclusive()
    try { return work().also { setTransactionSuccessful() } } finally { endTransaction() }
}

class Db(context: Context) : SQLiteOpenHelper(context, "corsaircast.db", null, 1) {
    init { setWriteAheadLoggingEnabled(true) }

    override fun onCreate(d: SQLiteDatabase) {
        d.execSQL("CREATE TABLE channel(key TEXT PRIMARY KEY, name TEXT NOT NULL, country TEXT, languages TEXT NOT NULL, genres TEXT NOT NULL, logo TEXT)")
        d.execSQL(
            "CREATE TABLE stream(url TEXT PRIMARY KEY, key TEXT NOT NULL, quality INTEGER NOT NULL, user_agent TEXT, referrer TEXT," +
                "status INTEGER NOT NULL DEFAULT 2, ms INTEGER, checked_at INTEGER NOT NULL DEFAULT 0, fails INTEGER NOT NULL DEFAULT 0," +
                "shuffle INTEGER NOT NULL DEFAULT (random() & 1073741823), seen INTEGER NOT NULL)",
        )
        d.execSQL("CREATE INDEX stream_key ON stream(key)")
        d.execSQL("CREATE TABLE favourite(key TEXT PRIMARY KEY)")
        d.execSQL("CREATE TABLE history(key TEXT PRIMARY KEY, at INTEGER NOT NULL)")
        d.execSQL("CREATE TABLE setting(k TEXT PRIMARY KEY, v TEXT NOT NULL)")
    }
    override fun onUpgrade(d: SQLiteDatabase, old: Int, new: Int) = Unit

    private fun put(table: String, vararg v: Pair<String, Any>) {
        val values = ContentValues()
        for ((k, x) in v) if (x is Long) values.put(k, x) else values.put(k, x.toString())
        writableDatabase.insertWithOnConflict(table, null, values, SQLiteDatabase.CONFLICT_REPLACE)
    }

    /** Replaces the channel list. Check results, favourites and history survive. */
    fun store(c: Catalog, now: Long) = writableDatabase.run {
        write {
            execSQL("DELETE FROM channel")
            compileStatement("INSERT INTO channel VALUES(?,?,?,?,?,?)").use { q ->
                for (x in c.channels) {
                    q.clearBindings()
                    q.bindString(1, x.key); q.bindString(2, x.name); x.country?.let { q.bindString(3, it) }
                    q.bindString(4, JSONArray(x.languages).toString()); q.bindString(5, JSONArray(x.genres).toString())
                    x.logo?.let { q.bindString(6, it) }
                    q.executeInsert()
                }
            }
            val update = compileStatement("UPDATE stream SET key=?,quality=?,user_agent=?,referrer=?,seen=? WHERE url=?")
            val insert = compileStatement("INSERT INTO stream(key,quality,user_agent,referrer,seen,url) VALUES(?,?,?,?,?,?)")
            for (s in c.streams) for (q in listOf(update, insert)) {
                q.clearBindings()
                q.bindString(1, s.key); q.bindLong(2, s.quality.toLong()); s.userAgent?.let { q.bindString(3, it) }
                s.referrer?.let { q.bindString(4, it) }; q.bindLong(5, now); q.bindString(6, s.url)
                if (q === update) { if (q.executeUpdateDelete() > 0) break } else q.executeInsert()
            }
            update.close(); insert.close()
            execSQL("DELETE FROM stream WHERE seen<>?", arrayOf(now))
            put("setting", "k" to "languages_all", "v" to JSONObject(c.languages))
            put("setting", "k" to "countries_all", "v" to JSONObject(c.countries))
            put("setting", "k" to "catalog_at", "v" to now.toString())
        }
    }

    fun setting(k: String): String? = readableDatabase.rawQuery("SELECT v FROM setting WHERE k=?", arrayOf(k)).all { it.getString(0) }.firstOrNull()
    fun setSetting(k: String, v: String) = put("setting", "k" to k, "v" to v)
    fun setFavourite(key: String, on: Boolean) {
        if (on) put("favourite", "key" to key) else writableDatabase.delete("favourite", "key=?", arrayOf(key))
    }
    fun watched(key: String) = put("history", "key" to key, "at" to now())

    fun loaded(offline: Boolean, metered: Boolean): String {
        val out = StringBuilder(4_000_000).append("{\"items\":[")
        fun q(v: String?) = if (v == null) "null" else JSONObject.quote(v)
        readableDatabase.rawQuery(
            "SELECT c.key,c.name,c.country,c.languages,c.genres,c.logo,MAX(s.quality),MAX(s.status),f.key IS NOT NULL,h.at " +
                "FROM channel c JOIN stream s ON s.key=c.key LEFT JOIN favourite f ON f.key=c.key LEFT JOIN history h ON h.key=c.key GROUP BY c.key", null,
        ).use {
            while (it.moveToNext()) {
                if (!it.isFirst) out.append(',')
                out.append("{\"key\":").append(q(it.getString(0))).append(",\"name\":").append(q(it.getString(1)))
                    .append(",\"country\":").append(q(it.text(2))).append(",\"languages\":").append(it.getString(3))
                    .append(",\"genres\":").append(it.getString(4)).append(",\"logo\":").append(q(it.text(5)))
                    .append(",\"quality\":").append(it.getInt(6)).append(",\"status\":").append(it.getInt(7))
                    .append(",\"favourite\":").append(it.getInt(8) == 1).append(",\"watched\":").append(it.text(9)).append('}')
            }
        }
        return out.append("],\"languages\":").append(setting("languages_all") ?: "{}").append(",\"countries\":").append(setting("countries_all") ?: "{}")
            .append(",\"chosen\":").append(setting("languages") ?: "[]").append(",\"volume\":100,\"offline\":").append(offline)
            .append(",\"metered\":").append(metered).append('}').toString()
    }

    fun due(now: Long, limit: Int): List<Target> {
        val chosen = JSONArray(setting("languages") ?: "[]").let { a -> List(a.length()) { "\"${a.getString(it)}\"" } }
        return readableDatabase.rawQuery(
            "SELECT s.url,s.user_agent,s.referrer,s.status,s.checked_at,s.fails,s.shuffle,f.key IS NOT NULL,c.languages " +
                "FROM stream s JOIN channel c ON c.key=s.key LEFT JOIN favourite f ON f.key=s.key", null,
        ).all { r ->
            val languages = r.getString(8)
            Check(r.getInt(3), r.getLong(4), r.getInt(5), r.getInt(6), r.getInt(7) == 1, chosen.any { it in languages }) to Target(r.getString(0), r.text(1), r.text(2))
        }.filter { it.first.due(now) }.sortedWith(compareBy(CHECK_ORDER) { it.first }).take(limit).map { it.second }
    }

    /** Saves check results (null = dead) and returns the channels' new status. */
    fun record(results: List<Pair<String, Int?>>, now: Long): Map<String, Int> = writableDatabase.run {
        write {
            val changed = HashMap<String, Int>()
            for ((url, ms) in results) {
                val status = if (ms == null) DEAD else if (ms > SLOW_MS) SLOW else LIVE
                execSQL("UPDATE stream SET status=?1,ms=?2,checked_at=?3,fails=CASE WHEN ?1=1 THEN fails+1 ELSE 0 END WHERE url=?4", arrayOf<Any?>(status, ms, now, url))
                rawQuery("SELECT key,MAX(status) FROM stream WHERE key=(SELECT key FROM stream WHERE url=?) GROUP BY key", arrayOf(url)).use {
                    if (it.moveToFirst()) changed[it.getString(0)] = it.getInt(1)
                }
            }
            changed
        }
    }

    /** A channel's streams, the one most likely to work first. */
    fun streams(key: String): List<Stream> = readableDatabase
        .rawQuery("SELECT url,key,quality,user_agent,referrer FROM stream WHERE key=? ORDER BY status DESC,quality DESC,ms", arrayOf(key))
        .all { Stream(it.getString(0), it.getString(1), it.getInt(2), it.text(3), it.text(4)) }
}
