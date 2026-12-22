package quest.bootybay.corsaircast

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.SurfaceView
import android.widget.FrameLayout
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.okhttp.OkHttpDataSource
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import kotlin.math.roundToInt

/** The video, on its own surface under the transparent web page. */
@OptIn(UnstableApi::class)
class Tv(context: Context, private val client: OkHttpClient) : FrameLayout(context), Player.Listener {
    private val main = Handler(Looper.getMainLooper())
    private val surface = SurfaceView(context)
    private val player: ExoPlayer = ExoPlayer.Builder(context).build()
    private var shape = 16f / 9
    private var wanted = false

    /** Bumped on every play and stop, so late answers for the last channel are dropped. */
    @Volatile private var turn = 0
    @Volatile private var idle = true
    @Volatile private var seconds = 0.0
    @Volatile private var height = 0

    init {
        setBackgroundColor(0xFF000000.toInt())
        addView(surface, LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.MATCH_PARENT, Gravity.CENTER))
        player.setVideoSurfaceView(surface)
        player.setAudioAttributes(AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true)
        player.setHandleAudioBecomingNoisy(true)
        player.addListener(this)
        tick()
    }

    /** Counts seconds that really played. A live stream's own clock also moves while it is stuck. */
    private fun tick() {
        if (player.isPlaying) seconds += 0.25
        main.postDelayed(::tick, 250)
    }

    fun status() = """{"idle":$idle,"position":${if (seconds > 0) seconds else null},"height":${if (height > 0) height else null}}"""

    /** Call from a background thread: it may look at the address first. */
    fun play(s: Stream) {
        val mine = synchronized(this) { ++turn }
        idle = false; seconds = 0.0; height = 0
        val type = kind(s)
        main.post {
            if (mine != turn) return@post
            val web = OkHttpDataSource.Factory(client).setUserAgent(s.userAgent ?: USER_AGENT)
            s.referrer?.let { web.setDefaultRequestProperties(mapOf("Referer" to it)) }
            seconds = 0.0; height = 0
            wanted = true
            keepScreenOn = true
            player.setMediaSource(DefaultMediaSourceFactory(web).createMediaSource(MediaItem.Builder().setUri(s.url).setMimeType(type).build()))
            player.prepare()
            player.play()
        }
    }

    fun stop() {
        synchronized(this) { ++turn }
        idle = true
        main.post { wanted = false; keepScreenOn = false; player.stop(); player.clearMediaItems() }
    }

    fun mute(on: Boolean) { main.post { player.volume = if (on) 0f else 1f } }

    /** Live TV can't be paused for long, so leaving the app stops it and coming back tunes in again. */
    fun hidden() { if (wanted) player.stop() }
    fun shown() { if (wanted) retune() }

    private fun retune() { idle = false; player.seekToDefaultPosition(); player.prepare(); player.play() }

    private fun kind(s: Stream): String? {
        val url = s.url.toHttpUrlOrNull() ?: return null
        val path = url.encodedPath.lowercase()
        if (path.endsWith(".m3u8")) return MimeTypes.APPLICATION_M3U8
        if (path.endsWith(".mpd")) return MimeTypes.APPLICATION_MPD
        val p = try {
            fetch(client, url, Target(s.url, s.userAgent, s.referrer), 1024, System.nanoTime() / 1_000_000 + 8000)
        } catch (_: Exception) { null } ?: return null
        return if (isPlaylist(p.body)) MimeTypes.APPLICATION_M3U8 else if ("dash+xml" in p.type) MimeTypes.APPLICATION_MPD else null
    }

    override fun onPlayerError(error: PlaybackException) {
        if (error.errorCode == PlaybackException.ERROR_CODE_BEHIND_LIVE_WINDOW) retune() else idle = true
    }
    override fun onPlaybackStateChanged(state: Int) { if (state == Player.STATE_ENDED) idle = true }
    override fun onVideoSizeChanged(v: VideoSize) {
        if (v.width == 0 || v.height == 0) return
        height = v.height
        shape = v.width * v.pixelWidthHeightRatio / v.height
        fit(getWidth(), getHeight())
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) { post { fit(w, h) } }
    private fun fit(w: Int, h: Int) {
        if (w == 0 || h == 0) return
        val wide = w.toFloat() / h > shape
        surface.layoutParams = LayoutParams(if (wide) (h * shape).roundToInt() else w, if (wide) h else (w / shape).roundToInt(), Gravity.CENTER)
    }

    fun release() { main.removeCallbacksAndMessages(null); player.release() }
}
