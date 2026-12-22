package quest.bootybay.corsaircast

import android.util.JsonReader
import android.util.JsonToken
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException

class ApiChannel(val id: String, val name: String, val country: String?, val categories: List<String>, val nsfw: Boolean)
class ApiStream(val channel: String?, val feed: String?, val url: String, val quality: String?, val userAgent: String?, val referrer: String?)
class ApiFeed(val channel: String, val id: String, val name: String, val main: Boolean, val languages: List<String>)
class ApiLogo(val channel: String, val feed: String?, val inUse: Boolean, val width: Double, val url: String)

class Channel(val key: String, val name: String, val country: String?, val languages: List<String>, val genres: List<String>, val logo: String?)
class Stream(val url: String, val key: String, val quality: Int, val userAgent: String?, val referrer: String?)
class Catalog(val channels: List<Channel>, val streams: List<Stream>, val languages: Map<String, String>, val countries: Map<String, String>)

private const val API = "https://iptv-org.github.io/api/"

/** One JSON object with only the simple fields we use. */
private class Row(private val m: Map<String, Any?>) {
    fun text(k: String) = m[k] as? String
    fun flag(k: String) = m[k] == true
    fun number(k: String) = m[k] as? Double ?: 0.0
    @Suppress("UNCHECKED_CAST")
    fun list(k: String) = m[k] as? List<String> ?: emptyList()
}

private fun JsonReader.value(): Any? = when (peek()) {
    JsonToken.STRING -> nextString()
    JsonToken.BOOLEAN -> nextBoolean()
    JsonToken.NUMBER -> nextDouble()
    JsonToken.BEGIN_ARRAY -> {
        val out = ArrayList<String>()
        beginArray()
        while (hasNext()) if (peek() == JsonToken.STRING) out.add(nextString()) else skipValue()
        endArray()
        out
    }
    else -> { skipValue(); null }
}

private fun <T> rows(client: OkHttpClient, name: String, make: (Row) -> T?): List<T> {
    val out = ArrayList<T>()
    client.newCall(Request.Builder().url("$API$name.json").header("User-Agent", USER_AGENT).build()).execute().use { r ->
        if (!r.isSuccessful) throw IOException("$name: the server answered ${r.code}")
        JsonReader(r.body!!.charStream()).use { j ->
            j.beginArray()
            while (j.hasNext()) {
                val m = HashMap<String, Any?>()
                j.beginObject()
                while (j.hasNext()) m[j.nextName()] = j.value()
                j.endObject()
                make(Row(m))?.let(out::add)
            }
            j.endArray()
        }
    }
    return out
}

fun downloadCatalog(client: OkHttpClient): Catalog {
    val channels = rows(client, "channels") { r -> ApiChannel(r.text("id") ?: return@rows null, r.text("name") ?: return@rows null, r.text("country"), r.list("categories"), r.flag("is_nsfw")) }
    val streams = rows(client, "streams") { r -> ApiStream(r.text("channel"), r.text("feed"), r.text("url") ?: return@rows null, r.text("quality"), r.text("user_agent"), r.text("referrer")) }
    val feeds = rows(client, "feeds") { r -> ApiFeed(r.text("channel") ?: return@rows null, r.text("id") ?: return@rows null, r.text("name") ?: "", r.flag("is_main"), r.list("languages")) }
    val logos = rows(client, "logos") { r -> ApiLogo(r.text("channel") ?: return@rows null, r.text("feed"), r.flag("in_use"), r.number("width"), r.text("url") ?: return@rows null) }
    val blocked = rows(client, "blocklist") { it.text("channel") }.toSet()
    fun names(file: String) = rows(client, file) { r -> (r.text("code") ?: return@rows null) to (r.text("name") ?: return@rows null) }.toMap()
    val c = join(channels, streams, feeds, logos, blocked)
    if (c.channels.isEmpty()) throw IOException("the channel list came back empty")
    val languages = c.channels.flatMapTo(HashSet()) { it.languages }
    val countries = c.channels.mapNotNullTo(HashSet()) { it.country }
    return Catalog(c.channels, c.streams, names("languages").filterKeys { it in languages }, names("countries").filterKeys { it in countries })
}

private val QUALITY_NAMES = setOf("SD", "HD", "FHD", "UHD", "4K")
private val SCIFI = listOf(
    "sci-fi", "scifi", "sci fi", "syfy", "science fiction", "ciencia ficci", "star trek", "stargate",
    "doctor who", "twilight zone", "outer limits", "battlestar", "farscape", "andromeda", "babylon 5",
)
private val DRAMA = listOf("drama", "novela", "telenovel")
private val SAME = setOf(
    "news", "movies", "sports", "documentary", "music", "entertainment", "comedy", "family",
    "culture", "classic", "business", "religious", "weather", "shop", "general",
)

fun genres(name: String, categories: List<String>): List<String> {
    val lower = name.lowercase()
    val out = LinkedHashSet<String>()
    // iptv-org has no science fiction or drama category, so names decide.
    if (SCIFI.any { it in lower }) out.add("scifi")
    if (DRAMA.any { it in lower }) out.add("drama")
    for (c in categories) when (c) {
        "series" -> out.add("drama")
        "animation", "kids" -> out.add("kids")
        "science", "education" -> out.add("learning")
        "cooking", "travel", "outdoor", "auto", "relax", "lifestyle" -> out.add("lifestyle")
        "legislative", "public" -> out.add("public")
        in SAME -> out.add(c)
    }
    return if (out.isEmpty()) listOf("other") else out.toList()
}

fun join(channels: List<ApiChannel>, streams: List<ApiStream>, feeds: List<ApiFeed>, logos: List<ApiLogo>, blocked: Set<String>): Catalog {
    val byId = channels.filter { !it.nsfw && it.id !in blocked && "xxx" !in it.categories }.associateBy { it.id }
    val feedById = feeds.associateBy { it.channel to it.id }
    val mainFeed = feeds.filter { it.main }.associateBy { it.channel }
    // Best logo per channel and per feed: one in use first, then the widest.
    val logo = HashMap<Pair<String, String?>, ApiLogo>()
    for (l in logos) if (l.url.startsWith("http")) {
        val old = logo[l.channel to l.feed]
        if (old == null || compareValuesBy(l, old, { it.inUse }, { it.width }) > 0) logo[l.channel to l.feed] = l
    }
    val out = sortedMapOf<String, Channel>()
    val outStreams = ArrayList<Stream>()
    val seen = HashSet<String>()
    fun clean(v: String?) = v?.takeIf { it.isNotEmpty() && it.all { c -> c in ' '..'~' } }
    for (s in streams) {
        // Streams not tied to a channel have no language, genre or safety flag.
        val c = byId[s.channel ?: continue] ?: continue
        val url = s.url.toHttpUrlOrNull() ?: continue
        if (!isPublicUrl(url) || !seen.add(s.url)) continue
        val main = mainFeed[c.id]
        val feed = s.feed?.let { feedById[c.id to it] } ?: main
        val own = feed != null && main != null && !feed.main && !(feed.name.uppercase() in QUALITY_NAMES && feed.languages == main.languages)
        val key = if (own) "${c.id}@${feed!!.id}" else c.id
        out.getOrPut(key) {
            Channel(
                key, if (own) "${c.name} (${feed!!.name})" else c.name, c.country, feed?.languages ?: emptyList(),
                genres(c.name, c.categories), (logo[c.id to feed?.id] ?: logo[c.id to null])?.url,
            )
        }
        outStreams.add(Stream(s.url, key, s.quality?.trimEnd('p', 'i')?.toIntOrNull() ?: 0, clean(s.userAgent), clean(s.referrer)))
    }
    return Catalog(out.values.toList(), outStreams, emptyMap(), emptyMap())
}
