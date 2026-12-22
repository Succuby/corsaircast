package quest.bootybay.corsaircast

import android.annotation.SuppressLint
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Bundle
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private const val HOST = "appassets.androidplatform.net"
private const val CATALOG_MAX_AGE = 24 * 3600L
private const val RULES = "default-src 'self'; img-src 'self' https: http: data:; style-src 'self' 'unsafe-inline'"

class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private lateinit var tv: Tv
    private lateinit var db: Db
    private lateinit var checker: Checker
    private val client: OkHttpClient = webClient()
    private val refreshing = AtomicBoolean()
    /** Streams of the channel being tuned, fixed so "try the next one" is stable. */
    private var attempts: List<Stream> = emptyList()
    private var mobileDataAllowed = false
    private var networkMetered = false
    private val network = object : ConnectivityManager.NetworkCallback() {
        override fun onCapabilitiesChanged(n: Network, c: NetworkCapabilities) {
            networkMetered = !c.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
            applyMetered()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        db = Db(this)
        checker = Checker(db, checkClient(client), ::sendStatus)
        tv = Tv(this, client)
        web = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            isVerticalScrollBarEnabled = false
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            // Some logos only exist on plain http.
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE
            webViewClient = Pages()
        }
        setContentView(FrameLayout(this).apply { addView(tv, MATCH_PARENT, MATCH_PARENT); addView(web, MATCH_PARENT, MATCH_PARENT) })
        ViewCompat.setOnApplyWindowInsetsListener(web) { _, i -> sendInsets(i); i }
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = send("back", "null")
        })
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
        web.loadUrl("https://$HOST/index.html")
        checker.start()
        thread(isDaemon = true) { keepCatalogFresh() }
    }

    override fun onStart() { super.onStart(); checker.visible = true; web.onResume(); tv.shown() }
    override fun onStop() { checker.visible = false; tv.hidden(); web.onPause(); super.onStop() }
    override fun onDestroy() {
        getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network)
        tv.release()
        web.destroy()
        super.onDestroy()
        // The check threads belong to the process, so end it with its only screen.
        if (isFinishing) android.os.Process.killProcess(android.os.Process.myPid())
    }

    private fun send(event: String, json: String) = runOnUiThread {
        web.evaluateJavascript("window.corsaircast&&window.corsaircast(${JSONObject.quote(event)},$json)", null)
    }
    private fun sendStatus(changed: Map<String, Int>) {
        val list = JSONArray().also { for ((k, v) in changed) it.put(JSONArray().put(k).put(v)) }
        send("status", """{"changed":$list,"offline":${checker.offline},"metered":${checker.metered}}""")
    }
    private fun applyMetered() {
        val now = networkMetered && !mobileDataAllowed
        if (now != checker.metered) { checker.metered = now; sendStatus(emptyMap()) }
    }
    private fun sendInsets(i: WindowInsetsCompat) {
        val b = i.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        val d = resources.displayMetrics.density
        send("insets", "[${b.top / d},${b.right / d},${b.bottom / d},${b.left / d}]")
    }

    private fun keepCatalogFresh() {
        while (true) {
            val age = now() - (db.setting("catalog_at")?.toLongOrNull() ?: 0)
            if (age < CATALOG_MAX_AGE || !checker.visible) { Thread.sleep(if (age < CATALOG_MAX_AGE) 600_000 else 1000); continue }
            if (!refresh()) Thread.sleep(60_000)
        }
    }
    private fun refresh(): Boolean {
        if (!refreshing.compareAndSet(false, true)) return true
        var error: String? = null
        try {
            db.store(downloadCatalog(client), now())
            checker.reorder()
        } catch (e: Exception) { error = e.message ?: e.toString() } finally { refreshing.set(false) }
        send("catalog", error?.let(JSONObject::quote) ?: "null")
        return error == null
    }

    /** The same commands the Windows app has. Runs on a WebView background thread. */
    private fun command(name: String, a: JSONObject): String {
        when (name) {
            "load" -> return db.loaded(checker.offline, checker.metered)
            "ready" -> runOnUiThread { ViewCompat.getRootWindowInsets(web)?.let(::sendInsets) }
            "refresh" -> thread(isDaemon = true) { refresh() }
            "allow_mobile_data" -> runOnUiThread { mobileDataAllowed = true; applyMetered() }
            "set_languages" -> { db.setSetting("languages", a.getJSONArray("languages").toString()); checker.reorder() }
            "set_favourite" -> db.setFavourite(a.getString("key"), a.getBoolean("on"))
            "play" -> return play(a.getString("key"), a.getInt("attempt")).toString()
            "report" -> {
                val s = synchronized(this) { attempts.getOrNull(a.getInt("attempt")) }
                // Tuning in takes longer than a check, so it never counts as slow.
                if (s != null && !checker.offline) sendStatus(db.record(listOf(s.url to if (a.isNull("ms")) null else minOf(a.getInt("ms"), SLOW_MS)), now()))
            }
            "stop" -> { checker.playing = false; tv.stop() }
            "set_mute" -> tv.mute(a.getBoolean("muted"))
            "set_volume" -> Unit
            "set_fullscreen" -> a.getBoolean("on").let { on -> runOnUiThread { fullscreen(on) } }
            "player_status" -> return tv.status()
            "leave" -> runOnUiThread { moveTaskToBack(true) }
            else -> error("unknown command")
        }
        return "null"
    }

    private fun play(key: String, attempt: Int): Int {
        val list = synchronized(this) {
            if (attempt == 0 || attempts.firstOrNull()?.key != key) {
                attempts = db.streams(key)
                db.watched(key)
            }
            attempts
        }
        val s = list.getOrNull(attempt) ?: error("no more streams")
        checker.playing = true
        tv.play(s)
        return list.size
    }

    private fun fullscreen(on: Boolean) {
        requestedOrientation = if (on) ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        WindowCompat.getInsetsController(window, web).run {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (on) hide(WindowInsetsCompat.Type.systemBars()) else show(WindowInsetsCompat.Type.systemBars())
        }
    }

    /** Serves the bundled page and answers its commands. Nothing else can load here. */
    private inner class Pages : WebViewClient() {
        override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest) = r.url.host != HOST
        override fun shouldInterceptRequest(v: WebView, r: WebResourceRequest): WebResourceResponse? {
            if (r.url.host != HOST) return null
            val path = r.url.path.orEmpty().trimStart('/')
            if (path.startsWith("api/")) return try {
                answer(200, "application/json", command(path.removePrefix("api/"), JSONObject(r.url.getQueryParameter("a") ?: "{}")).toByteArray())
            } catch (e: Exception) { answer(500, "text/plain", (e.message ?: e.toString()).toByteArray()) }
            val type = when (path.substringAfterLast('.')) { "html" -> "text/html"; "js" -> "text/javascript"; "css" -> "text/css"; else -> "application/octet-stream" }
            return try { answer(200, type, assets.open("www/$path").use { it.readBytes() }) } catch (_: Exception) { answer(404, "text/plain", ByteArray(0)) }
        }
        private fun answer(code: Int, type: String, body: ByteArray) = WebResourceResponse(
            type, "utf-8", code, if (code == 200) "OK" else "Error",
            mapOf("Content-Security-Policy" to RULES, "Cache-Control" to "no-store"), ByteArrayInputStream(body),
        )
        override fun onRenderProcessGone(v: WebView, d: RenderProcessGoneDetail): Boolean { recreate(); return true }
    }
}
