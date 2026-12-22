package quest.bootybay.corsaircast

import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

private const val WORKERS = 24
/** While a channel plays, most workers rest so the picture gets the bandwidth. */
private const val WORKERS_WHILE_PLAYING = 3
private const val PER_SITE = 4
private const val TIMEOUT_MS = 15_000L

sealed interface Playlist {
    data class Master(val next: String) : Playlist
    data class Media(val segment: String) : Playlist
    data object Unplayable : Playlist
}

private val PROTECTED = listOf("skd://", "widevine", "playready", "edef8ba9", "com.apple.streamingkeydelivery")

fun parsePlaylist(text: String): Playlist {
    var master = false
    var last: String? = null
    for (line in text.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }) {
        if (line.startsWith("#EXT-X-STREAM-INF")) master = true
        else if (line.startsWith("#EXT-X-KEY") || line.startsWith("#EXT-X-SESSION-KEY")) {
            // Paid-TV copy protection: we cannot play it.
            if (PROTECTED.any { it in line.lowercase() }) return Playlist.Unplayable
        } else if (!line.startsWith("#")) {
            if (master) return Playlist.Master(line)
            last = line
        }
    }
    return last?.let { Playlist.Media(it) } ?: Playlist.Unplayable
}

private fun start(b: ByteArray) = String(b, 0, minOf(b.size, 64), Charsets.ISO_8859_1).removePrefix("\u00ef\u00bb\u00bf").trimStart()
fun isPlaylist(b: ByteArray) = start(b).startsWith("#EXTM3U")
fun isMedia(b: ByteArray, type: String): Boolean {
    val s = start(b)
    val html = s.startsWith("<") && !s.startsWith("<?xml") && !s.startsWith("<MPD")
    return b.isNotEmpty() && !html && !type.startsWith("text/html") && !type.startsWith("application/json")
}

class Page(val url: HttpUrl, val type: String, val body: ByteArray)

/** Reads the start of an address, then drops the connection so the rest is never downloaded. */
fun fetch(client: OkHttpClient, url: HttpUrl, t: Target, max: Int, deadline: Long): Page? {
    if (!isPublicUrl(url)) return null
    val left = deadline - System.nanoTime() / 1_000_000
    if (left <= 0) return null
    val q = Request.Builder().url(url).header("User-Agent", t.userAgent ?: USER_AGENT)
    t.referrer?.let { q.header("Referer", it) }
    val call: Call = client.newCall(q.build()).apply { timeout().timeout(left, TimeUnit.MILLISECONDS) }
    val r: Response = call.execute()
    var whole = false
    try {
        if (!r.isSuccessful) return null
        val source = r.body!!.source()
        // A direct stream never ends, so stop once it is clearly not a playlist.
        source.request(188)
        val playlist = isPlaylist(source.buffer.snapshot(minOf(source.buffer.size, 64L).toInt()).toByteArray())
        // A playlist read to its end leaves the connection free for the next request.
        if (playlist) whole = !source.request(max.toLong())
        val body = source.buffer.readByteArray(minOf(source.buffer.size, if (playlist) max.toLong() else 188L))
        return Page(r.request.url, r.header("Content-Type").orEmpty().lowercase(), body)
    } finally {
        if (!whole) call.cancel()
        r.close()
    }
}

private fun works(client: OkHttpClient, t: Target): Boolean {
    var url = t.url.toHttpUrlOrNull() ?: return false
    val deadline = System.nanoTime() / 1_000_000 + TIMEOUT_MS
    // address -> list of qualities -> list of segments
    repeat(3) {
        val p = fetch(client, url, t, 1 shl 20, deadline) ?: return false
        if (!isPlaylist(p.body)) {
            val direct = p.body.firstOrNull() == 0x47.toByte() || p.type.startsWith("video/") || "octet-stream" in p.type || "dash+xml" in p.type
            return direct && isMedia(p.body, p.type)
        }
        when (val l = parsePlaylist(String(p.body))) {
            Playlist.Unplayable -> return false
            is Playlist.Master -> url = p.url.resolve(l.next) ?: return false
            is Playlist.Media -> {
                val s = fetch(client, p.url.resolve(l.segment) ?: return false, t, 188, deadline) ?: return false
                return isMedia(s.body, s.type)
            }
        }
    }
    return false
}

/** Tests streams while the app is open by fetching a real piece of video. */
class Checker(private val db: Db, private val client: OkHttpClient, private val emit: (Map<String, Int>) -> Unit) {
    @Volatile var playing = false
    @Volatile var visible = false
    @Volatile var metered = false
    @Volatile var offline = false
        private set
    private val waiting = ArrayDeque<Target>()
    private val busy = HashSet<String>()
    private val sites = ConcurrentHashMap<String, Semaphore>()
    private val done = LinkedBlockingQueue<Pair<String, Int?>>()

    /** Drop what is queued so the next pick uses the new language choice. */
    fun reorder() = synchronized(waiting) { waiting.clear() }

    fun start() {
        repeat(WORKERS) { n -> thread(name = "check-$n", isDaemon = true, priority = Thread.MIN_PRIORITY) { work(n) } }
        thread(name = "check-save", isDaemon = true) { save() }
    }

    private fun next(): Target? = synchronized(waiting) {
        if (waiting.isEmpty()) waiting.addAll(db.due(now(), 400 + busy.size).filter { it.url !in busy })
        waiting.removeFirstOrNull()?.also { busy.add(it.url) }
    }

    private fun work(n: Int) {
        Thread.sleep(500 + 40L * n)
        while (true) {
            if (!visible || metered || offline || (playing && n >= WORKERS_WHILE_PLAYING)) { Thread.sleep(1000); continue }
            val t = next()
            if (t == null) { Thread.sleep(20_000); continue }
            val gate = sites.getOrPut(t.url.toHttpUrlOrNull()?.host.orEmpty()) { Semaphore(PER_SITE) }
            gate.acquire()
            val from = System.nanoTime()
            val ok = try { works(client, t) } catch (_: Exception) { false } finally { gate.release() }
            // Android may cut the network once the app is hidden; that says nothing about the channel.
            if (ok || visible) done.add(t.url to if (ok) ((System.nanoTime() - from) / 1_000_000).toInt() else null)
            else synchronized(waiting) { busy.remove(t.url) }
        }
    }

    private fun online() = try {
        val c = client.newBuilder().callTimeout(8, TimeUnit.SECONDS).build()
        c.newCall(Request.Builder().url("https://iptv-org.github.io/api/categories.json").head().build()).execute().close()
        true
    } catch (_: Exception) { false }

    private fun save() {
        while (true) {
            val batch = arrayListOf(done.take())
            Thread.sleep(2000)
            done.drainTo(batch)
            val urls = batch.map { it.first }
            // If nothing works at all, suspect our own connection before blaming channels.
            if (batch.size >= 3 && batch.all { it.second == null } && !online()) {
                offline = true
                batch.clear()
            }
            emit(db.record(batch, now()))
            synchronized(waiting) { busy.removeAll(urls.toSet()) }
            if (offline) {
                while (!online()) Thread.sleep(5000)
                // Results from checks that were running during the outage don't count.
                val late = ArrayList<Pair<String, Int?>>().also { done.drainTo(it) }
                synchronized(waiting) { busy.removeAll(late.map { it.first }.toSet()) }
                offline = false
                emit(emptyMap())
            }
        }
    }
}
