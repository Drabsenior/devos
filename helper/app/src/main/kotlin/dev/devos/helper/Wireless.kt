package dev.devos.helper

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import kotlin.concurrent.thread

/** Where this phone's own wireless debugging is: Android picks another port each time it is turned on, and one more while a
 *  "Pair with pairing code" box is open, and announces both on the Wi-Fi. Call everything on the main thread. */
class Wireless(private val ctx: Context, private val changed: () -> Unit) {
    var adb = 0; private set
    var pair = 0; private set

    companion object {
        fun developer(ctx: Context) = Settings.Global.getInt(ctx.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
        fun on(ctx: Context) = Settings.Global.getInt(ctx.contentResolver, "adb_wifi_enabled", 0) == 1
        private const val CONNECT = "_adb-tls-connect._tcp"
        private const val PAIR = "_adb-tls-pairing._tcp"
    }

    private val nsd = ctx.getSystemService(NsdManager::class.java)
    private val main = Handler(Looper.getMainLooper())
    private val looking = mutableListOf<NsdManager.DiscoveryListener>()
    private val queue = ArrayDeque<NsdServiceInfo>()
    private var resolving = false
    private var pairName: String? = null

    fun start() { look(CONNECT); look(PAIR) }
    fun stop() {
        for (l in looking) try { nsd.stopServiceDiscovery(l) } catch (_: Exception) {}
        looking.clear(); queue.clear(); resolving = false
    }

    /** Wireless debugging was turned on or off, or the phone is on another network: look again from the start. */
    fun again() {
        stop(); set(0, 0)
        if (on(ctx)) start()
    }

    private fun set(a: Int, p: Int) { if (a != adb || p != pair) { adb = a; pair = p; changed() } }

    private fun look(type: String) {
        val l = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(t: String) {}
            override fun onDiscoveryStopped(t: String) {}
            override fun onStartDiscoveryFailed(t: String, e: Int) { val me = this; main.post { if (looking.remove(me)) main.postDelayed({ if (on(ctx)) look(type) }, 5000) } }
            override fun onStopDiscoveryFailed(t: String, e: Int) {}
            override fun onServiceFound(s: NsdServiceInfo) { val me = this; main.post { if (me in looking) { queue.addLast(s); next() } } }
            override fun onServiceLost(s: NsdServiceInfo) { main.post { if (type == PAIR && s.serviceName == pairName) { pairName = null; set(adb, 0) } } }
        }
        looking += l
        nsd.discoverServices(type, NsdManager.PROTOCOL_DNS_SD, l)
    }

    private fun next() {   // one at a time: Android refuses more
        if (resolving) return
        val s = queue.removeFirstOrNull() ?: return
        val pairing = s.serviceType.contains("pairing")
        resolving = true
        @Suppress("DEPRECATION")
        nsd.resolveService(s, object : NsdManager.ResolveListener {
            override fun onResolveFailed(s: NsdServiceInfo, e: Int) { main.post { resolving = false; next() } }
            override fun onServiceResolved(r: NsdServiceInfo) {
                @Suppress("DEPRECATION")
                val here = r.host?.hostAddress?.substringBefore('%') in ownAddresses()   // other phones announce theirs too
                main.post {
                    resolving = false; next()
                    if (!here) return@post
                    // Knocking at the pairing port would count as a wrong code; an old wireless debugging port can still be announced.
                    if (pairing) { pairName = s.serviceName; set(adb, r.port) } else check(r.port)
                }
            }
        })
    }

    private fun check(port: Int) = thread {
        val ok = try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", port), 1500) }; true } catch (_: Exception) { false }
        if (ok) main.post { if (on(ctx)) set(port, pair) }
    }

    private fun ownAddresses(): Set<String?> = NetworkInterface.getNetworkInterfaces().toList()
        .flatMap { it.inetAddresses.toList() }.map { it.hostAddress?.substringBefore('%') }.toSet()
}
