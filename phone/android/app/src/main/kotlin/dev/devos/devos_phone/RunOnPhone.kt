package dev.devos.devos_phone

// Run on phone (ADR 0017): what Flutter can't do from Dart. Finds this phone's own wireless-debugging port (Android
// advertises it on the Wi-Fi as _adb-tls-connect._tcp; the port changes each time it's turned on), opens Developer
// options, and keeps an ongoing notification whose Hot reload / Hot restart / Stop buttons call the Mac directly, so
// the app being developed can stay in front.

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.drawable.Icon
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.core.content.FileProvider
import io.flutter.plugin.common.MethodChannel
import org.json.JSONObject
import java.io.File
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

object RunOnPhone {
    const val CHANNEL = "run"
    private const val ID = 4242
    const val RELOAD = "dev.devos.run.RELOAD"
    const val RESTART = "dev.devos.run.RESTART"
    const val STOP = "dev.devos.run.STOP"

    fun handle(ctx: Context, method: String, args: Map<String, Any?>?, result: MethodChannel.Result) {
        when (method) {
            "adbPort" -> findAdbPort(ctx, result)
            "openDevSettings" -> {
                ctx.startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                result.success(true)
            }
            "install" -> {   // a new DevOS (ADR 0029): Android's installer takes it from here, and asks
                val file = File(args?.get("path") as String)
                val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.update", file)
                ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
                result.success(true)
            }
            "notify" -> {
                if (args?.get("show") == true) show(ctx, args["title"] as? String ?: "Run on phone", args["text"] as? String ?: "")
                else ctx.getSystemService(NotificationManager::class.java).cancel(ID)
                result.success(true)
            }
            else -> result.notImplemented()
        }
    }

    private fun ownAddresses(): Set<String> = NetworkInterface.getNetworkInterfaces().toList()
        .flatMap { it.inetAddresses.toList() }.mapNotNull { it.hostAddress?.substringBefore('%') }.toSet()

    /** Ports this phone advertises for its own wireless debugging (none: off, or not on Wi-Fi). Other phones on the
     *  same Wi-Fi advertise theirs too: only services at this phone's address count. Android's mDNS cache can still
     *  hold the port from before wireless debugging was last turned on (2026-12-19: 45231 and the live 44773), so all
     *  are returned and the caller keeps the one that answers. */
    private fun findAdbPort(ctx: Context, result: MethodChannel.Result) {
        val nsd = ctx.getSystemService(NsdManager::class.java)
        val mine = ownAddresses()
        val done = AtomicBoolean(false)
        val main = Handler(Looper.getMainLooper())
        var listener: NsdManager.DiscoveryListener? = null
        fun finish(v: Any?) {
            if (!done.compareAndSet(false, true)) return
            try { listener?.let { nsd.stopServiceDiscovery(it) } } catch (_: Exception) {}
            main.post { result.success(v) }
        }
        val queue = ArrayDeque<NsdServiceInfo>()
        val found = linkedSetOf<Int>()
        var resolving = false
        fun next() {   // one resolve at a time (Android refuses concurrent ones)
            if (resolving || done.get()) return
            val s = queue.removeFirstOrNull() ?: return
            resolving = true
            @Suppress("DEPRECATION")
            nsd.resolveService(s, object : NsdManager.ResolveListener {
                override fun onResolveFailed(s: NsdServiceInfo, e: Int) { main.post { resolving = false; next() } }
                override fun onServiceResolved(r: NsdServiceInfo) {
                    @Suppress("DEPRECATION")
                    val h = r.host?.hostAddress?.substringBefore('%')
                    if (h != null && h in mine) synchronized(found) { found.add(r.port) }
                    main.post { resolving = false; next() }
                }
            })
        }
        listener = object : NsdManager.DiscoveryListener {
            override fun onDiscoveryStarted(t: String) {}
            override fun onDiscoveryStopped(t: String) {}
            override fun onStartDiscoveryFailed(t: String, e: Int) { finish(emptyList<Int>()) }
            override fun onStopDiscoveryFailed(t: String, e: Int) {}
            override fun onServiceLost(s: NsdServiceInfo) {}
            override fun onServiceFound(s: NsdServiceInfo) { main.post { queue.addLast(s); next() } }
        }
        nsd.discoverServices("_adb-tls-connect._tcp", NsdManager.PROTOCOL_DNS_SD, listener)
        main.postDelayed({ finish(synchronized(found) { found.toList() }) }, 4000)
    }

    fun show(ctx: Context, title: String, text: String) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        if (nm.getNotificationChannel(CHANNEL) == null)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Run on phone", NotificationManager.IMPORTANCE_LOW).apply {
                description = "The app DevOS runs on this phone: Hot reload, Hot restart, Stop"
            })
        fun action(a: String, label: String, req: Int): Notification.Action {
            val pi = PendingIntent.getBroadcast(ctx, req, Intent(ctx, RunActionReceiver::class.java).setAction(a),
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
            return Notification.Action.Builder(null as Icon?, label, pi).build()
        }
        val open = PendingIntent.getActivity(ctx, 0, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(ctx, CHANNEL).setSmallIcon(R.drawable.ic_stat_devos).setContentTitle(title).setContentText(text)
            .setStyle(Notification.BigTextStyle().bigText(text))
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .addAction(action(RELOAD, "Hot reload", 1)).addAction(action(RESTART, "Hot restart", 2)).addAction(action(STOP, "Stop", 3))
            .build()
        nm.notify(ID, n)
    }

    fun cancel(ctx: Context) = ctx.getSystemService(NotificationManager::class.java).cancel(ID)

    /** POST to the Mac with the app's own pairing (devos://pair?host=..&port=..&token=.., as the app stored it).
     *  Plain HTTP inside the tailnet, as the Dart side does; over a socket, so the app's cleartext policy stays as is. */
    fun call(ctx: Context, path: String, body: String): JSONObject {
        val link = ctx.getSharedPreferences("FlutterSharedPreferences", Context.MODE_PRIVATE).getString("flutter.pairing", null)
            ?: throw IllegalStateException("not paired")
        val u = android.net.Uri.parse(link)
        val host = u.getQueryParameter("host")!!; val port = u.getQueryParameter("port")!!.toInt(); val token = u.getQueryParameter("token")!!
        Socket().use { s ->
            s.connect(InetSocketAddress(host, port), 8000); s.soTimeout = 130_000
            val b = body.toByteArray()
            s.getOutputStream().write(("POST $path HTTP/1.1\r\nHost: $host:$port\r\nAuthorization: Bearer $token\r\n" +
                "Content-Type: application/json\r\nContent-Length: ${b.size}\r\nConnection: close\r\n\r\n").toByteArray() + b)
            val resp = s.getInputStream().readBytes().toString(Charsets.UTF_8)
            val code = resp.substringAfter(' ').substringBefore(' ').toIntOrNull() ?: 0
            val json = JSONObject(resp.substringAfter("\r\n\r\n").let { if (resp.contains("chunked", true)) dechunk(it) else it })
            if (code != 200) throw IllegalStateException(json.optString("error", "HTTP $code"))
            return json
        }
    }
    private fun dechunk(s: String): String {
        val out = StringBuilder(); var i = 0
        while (i < s.length) {
            val nl = s.indexOf("\r\n", i); if (nl < 0) break
            val n = s.substring(i, nl).trim().toIntOrNull(16) ?: break
            if (n == 0) break
            out.append(s, nl + 2, nl + 2 + n); i = nl + 2 + n + 2
        }
        return out.toString()
    }
}

class RunActionReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        val (path, body, label) = when (intent.action) {
            RunOnPhone.RELOAD -> Triple("/api/phone-run/reload", "{}", "Hot reload")
            RunOnPhone.RESTART -> Triple("/api/phone-run/reload", "{\"full\":true}", "Hot restart")
            RunOnPhone.STOP -> Triple("/api/phone-run/stop", "{}", "Stop")
            else -> return
        }
        val pending = goAsync()
        RunOnPhone.show(ctx, "Run on phone", "$label…")
        thread {
            try {
                val j = RunOnPhone.call(ctx, path, body)
                if (intent.action == RunOnPhone.STOP) RunOnPhone.cancel(ctx)
                else {
                    val r = j.optJSONObject("result")
                    val run = j.optJSONObject("run")
                    val name = run?.optString("project")?.takeIf { it.isNotEmpty() && it != "null" } ?: "The app"
                    val text = if (r == null) "$label sent"
                        else if (r.optBoolean("ok")) "$label: ${r.optString("message")} (${"%.1f".format(r.optLong("ms") / 1000.0)} s)"
                        else "$label failed: ${r.optString("message")}"
                    RunOnPhone.show(ctx, "$name on this phone", text)
                }
            } catch (e: Exception) {
                RunOnPhone.show(ctx, "Run on phone", "$label: couldn't reach your Mac (${e.message ?: e.javaClass.simpleName})")
            } finally { pending.finish() }
        }
    }
}
