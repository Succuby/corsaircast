package quest.bootybay.corsaircast

import okhttp3.ConnectionPool
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Protocol
import java.io.IOException
import java.net.Inet6Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.UnknownHostException
import java.net.Socket
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory

const val USER_AGENT = "Mozilla/5.0 (Linux; Android 14; Mobile) CorsairCast/0.1"

fun isPublic(ip: InetAddress): Boolean {
    val b = ip.address
    val uniqueLocal = ip is Inet6Address && (b[0].toInt() and 0xfe) == 0xfc
    val broadcast = b.size == 4 && b.all { it == (-1).toByte() }
    return !(ip.isSiteLocalAddress || ip.isLoopbackAddress || ip.isLinkLocalAddress || ip.isAnyLocalAddress || ip.isMulticastAddress || uniqueLocal || broadcast)
}

/** Channel lists are written by strangers, so never let one point at the user's own router or other devices at home. */
fun isPublicUrl(u: HttpUrl): Boolean {
    val h = u.host.trimEnd('.').lowercase()
    if (h.contains(':') || h.matches(Regex("[0-9.]+"))) return runCatching { isPublic(InetAddress.getByName(h)) }.getOrDefault(false)
    return h.contains('.') && !h.endsWith(".local") && !h.endsWith(".localhost") && !h.endsWith(".lan")
}

private object PublicDns : Dns {
    override fun lookup(hostname: String): List<InetAddress> =
        Dns.SYSTEM.lookup(hostname).filter(::isPublic).ifEmpty { throw UnknownHostException(hostname) }
}

fun webClient(): OkHttpClient = OkHttpClient.Builder()
    .dns(PublicDns)
    .connectTimeout(6, TimeUnit.SECONDS)
    .readTimeout(15, TimeUnit.SECONDS)
    // Runs for every redirect as well.
    .addNetworkInterceptor { chain ->
        if (!isPublicUrl(chain.request().url)) throw IOException("address not allowed")
        chain.proceed(chain.request())
    }
    .build()

/** Checks only need the first bytes, so a small buffer keeps servers from sending much more than that. */
private object SmallSockets : SocketFactory() {
    private fun small() = Socket().apply { receiveBufferSize = 8 * 1024 }
    override fun createSocket() = small()
    override fun createSocket(host: String, port: Int) = small().apply { connect(InetSocketAddress(host, port)) }
    override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int) = createSocket(host, port)
    override fun createSocket(host: InetAddress, port: Int) = small().apply { connect(InetSocketAddress(host, port)) }
    override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int) = createSocket(host, port)
}

fun checkClient(base: OkHttpClient): OkHttpClient = base.newBuilder()
    .socketFactory(SmallSockets)
    .protocols(listOf(Protocol.HTTP_1_1))
    .connectionPool(ConnectionPool(24, 10, TimeUnit.SECONDS))
    .build()
