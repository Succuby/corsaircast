package quest.bootybay.corsaircast

import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EngineTest {
    private fun ch(id: String, name: String, nsfw: Boolean = false) = ApiChannel(id, name, "QA", listOf("news"), nsfw)
    private fun st(channel: String?, feed: String?, url: String, q: String? = null) = ApiStream(channel, feed, url, q, null, null)
    private val sample = join(
        listOf(ch("AJ.qa", "Al Jazeera"), ch("Bad.us", "Bad", true), ch("Blocked.us", "Blocked")),
        listOf(
            st("AJ.qa", "Arabic", "https://a.example/1.m3u8", "1080p"), st("AJ.qa", "English", "https://a.example/2.m3u8", "720p"),
            st("AJ.qa", "SD", "https://a.example/3.m3u8", "576i"), st("AJ.qa", "SD", "http://192.168.1.1/admin"),
            st("Bad.us", null, "https://a.example/4.m3u8"), st("Blocked.us", null, "https://a.example/5.m3u8"), st(null, null, "https://a.example/6.m3u8"),
        ),
        listOf(ApiFeed("AJ.qa", "Arabic", "Arabic", true, listOf("ara")), ApiFeed("AJ.qa", "English", "English", false, listOf("eng")), ApiFeed("AJ.qa", "SD", "SD", false, listOf("ara"))),
        listOf(ApiLogo("AJ.qa", null, false, 900.0, "https://l/old"), ApiLogo("AJ.qa", null, true, 100.0, "https://l/new")),
        setOf("Blocked.us"),
    )

    @Test fun languagesStayWithTheirFeed() {
        assertEquals(listOf("AJ.qa", "AJ.qa@English"), sample.channels.map { it.key })
        assertEquals(listOf(listOf("ara"), listOf("eng")), sample.channels.map { it.languages })
        assertEquals("Al Jazeera (English)", sample.channels[1].name)
        assertEquals("https://l/new", sample.channels[0].logo)
    }
    @Test fun dropsAdultBlockedUnlinkedAndPrivate() {
        assertEquals(3, sample.streams.size)
        assertEquals(2, sample.streams.count { it.key == "AJ.qa" })
        assertEquals(576, sample.streams[2].quality)
    }
    @Test fun genreRules() {
        assertEquals(listOf("scifi", "drama"), genres("SYFY", listOf("series")))
        assertEquals(listOf("kids"), genres("X", listOf("kids", "animation")))
        assertEquals(listOf("other"), genres("X", emptyList()))
    }
    @Test fun playlists() {
        assertEquals(Playlist.Master("low/a.m3u8"), parsePlaylist("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nlow/a.m3u8\n"))
        assertEquals(Playlist.Media("2.ts"), parsePlaylist("#EXTM3U\r\n#EXTINF:6,\r\n1.ts\r\n#EXTINF:6,\r\n2.ts\r\n"))
        assertEquals(Playlist.Unplayable, parsePlaylist("#EXTM3U\n#EXT-X-ENDLIST"))
        assertEquals(Playlist.Unplayable, parsePlaylist("#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\"\n1.ts"))
        assertEquals(Playlist.Media("1.ts"), parsePlaylist("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"k\"\n1.ts"))
    }
    @Test fun webPagesAreNotVideo() {
        assertTrue(isPlaylist("\uFEFF#EXTM3U\n".toByteArray()))
        assertFalse(isMedia("<!DOCTYPE html>".toByteArray(), ""))
        assertFalse(isMedia(ByteArray(0), "video/mp2t"))
        assertFalse(isMedia("{}".toByteArray(), "application/json"))
        assertTrue(isMedia(byteArrayOf(0x47, 0x40, 0x11), "video/mp2t"))
    }
    @Test fun onlyPublicAddresses() {
        for ((u, ok) in listOf(
            "https://example.com/a.m3u8" to true, "http://45.186.106.147:8880/x" to true, "http://192.168.1.1/" to false,
            "http://127.0.0.1:8080/" to false, "http://localhost/" to false, "http://router.lan/" to false, "http://[::1]/" to false,
            "http://[::ffff:10.0.0.1]/" to false, "http://[fd00::1]/" to false, "rtmp://example.com/x" to false,
        )) assertEquals(u, ok, u.toHttpUrlOrNull()?.let(::isPublicUrl) ?: false)
    }
    @Test fun checkOrderAndRecheckTimes() {
        val t = 1_000_000L
        assertFalse(Check(LIVE, t - 3600, 0, 0, false, false).due(t))
        assertTrue(Check(LIVE, t - 25 * 3600, 0, 0, false, false).due(t))
        assertTrue(Check(DEAD, t - 7 * 3600, 1, 0, false, false).due(t))
        assertFalse(Check(DEAD, t - 7 * 3600, 2, 0, false, false).due(t))
        val fav = Check(LIVE, 5, 0, 9, true, false); val mine = Check(2, 0, 0, 8, false, true); val other = Check(2, 0, 0, 1, false, false)
        assertEquals(listOf(fav, mine, other), listOf(other, mine, fav).sortedWith(CHECK_ORDER))
    }
}
