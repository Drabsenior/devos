package dev.devos.helper

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.database.ContentObserver
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.provider.Settings
import org.json.JSONObject
import java.io.File
import java.io.OutputStream
import kotlin.concurrent.thread

/** What came with the app: the one-time key and the only computer that may connect. The Mac puts it in (guest.ts). */
class Invite(val json: JSONObject) {
    val id: String = json.getString("id")
    companion object {
        fun of(ctx: Context): Invite? = try { Invite(JSONObject(ctx.assets.open("invite.json").bufferedReader().readText())) } catch (_: Exception) { null }
    }
}

/** The session, from Start to Stop: runs the program that joins the helper's network (libguest.so, companion/tailnet/guest)
 *  and tells it where wireless debugging is. Its notification stays for as long as the other side can connect. */
class Session : Service() {
    enum class State { OFF, JOINING, JOINED, FAILED, ENDED }

    companion object {
        const val STOP = "dev.devos.helper.STOP"
        private const val CHANNEL = "session"
        var state = State.OFF; private set
        var message: String? = null; private set
        /** They are connected right now, and whether they have been since Start. */
        var inUse = false; private set
        var wasUsed = false; private set
        var onChange: (() -> Unit)? = null

        private fun prefs(ctx: Context) = ctx.getSharedPreferences("session", MODE_PRIVATE)
        /** This invitation was used up: its key works once, and Stop ends it for good. */
        fun over(ctx: Context, invite: Invite) = prefs(ctx).getString("over", null) == invite.id
        fun start(ctx: Context) { ctx.startForegroundService(Intent(ctx, Session::class.java)) }
        fun stop(ctx: Context) { ctx.startService(Intent(ctx, Session::class.java).setAction(STOP)) }
    }

    private val main = Handler(Looper.getMainLooper())
    private lateinit var wireless: Wireless
    private var program: Process? = null
    private var input: OutputStream? = null
    private var awake: PowerManager.WakeLock? = null
    private var invite: Invite? = null
    private val setting = object : ContentObserver(main) { override fun onChange(self: Boolean) { wireless.again(); tell() } }
    private val network = object : ConnectivityManager.NetworkCallback() {
        private var first = true
        override fun onAvailable(n: Network) { main.post { if (first) first = false else { send(JSONObject().put("cmd", "net")); wireless.again() } } }
    }

    override fun onBind(i: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        wireless = Wireless(this) { ports(); tell() }
        contentResolver.registerContentObserver(Settings.Global.getUriFor("adb_wifi_enabled"), false, setting)
        getSystemService(ConnectivityManager::class.java).registerDefaultNetworkCallback(network)
    }

    override fun onStartCommand(i: Intent?, flags: Int, id: Int): Int {
        show()   // first of all: Android closes an app that starts this way and shows nothing
        if (i?.action == STOP) { end(); return START_NOT_STICKY }
        val inv = Invite.of(this)
        if (inv == null || over(this, inv)) { stopSelf(); return START_NOT_STICKY }
        invite = inv
        if (program == null) run(inv)
        return START_STICKY   // closed by Android to save memory: it goes on where it was, without a new key
    }

    private fun set(s: State, m: String? = null) { state = s; message = m; tell() }
    private fun tell() { if (state != State.OFF) show(); onChange?.invoke() }

    private fun run(inv: Invite) {
        set(State.JOINING); inUse = false; wasUsed = false
        awake = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "devos:session").apply { acquire() }
        val dir = File(noBackupFilesDir, "net-${inv.id}").apply { mkdirs() }
        noBackupFilesDir.listFiles()?.forEach { if (it.name.startsWith("net-") && it != dir) it.deleteRecursively() }   // of earlier invitations
        val p = try {
            ProcessBuilder(File(applicationInfo.nativeLibraryDir, "libguest.so").path)
                .apply { environment()["HOME"] = dir.path; environment()["TMPDIR"] = cacheDir.path }.redirectErrorStream(false).start()
        } catch (e: Exception) { set(State.FAILED, "It can't run on this phone (${e.message})"); return }
        program = p; input = p.outputStream
        send(JSONObject(inv.json.toString()).put("cmd", "join").put("dir", dir.path))
        send(JSONObject().put("cmd", "about").put("about", JSONObject().put("brand", Build.MANUFACTURER).put("model", Build.MODEL)
            .put("android", Build.VERSION.RELEASE).put("sdk", Build.VERSION.SDK_INT)))
        wireless.again(); ports()
        thread { p.errorStream.copyTo(object : OutputStream() { override fun write(b: Int) {} }) }
        thread {
            try { p.inputStream.bufferedReader().forEachLine { l -> val e = try { JSONObject(l) } catch (_: Exception) { null }; if (e != null) main.post { if (program == p) heard(e) } } } catch (_: Exception) {}
            main.post { if (program == p) { program = null; if (state != State.ENDED && state != State.FAILED) set(State.FAILED, "It stopped by itself") ; finish() } }
        }
    }

    private fun heard(e: JSONObject) {
        when (e.optString("kind")) {
            "use" -> { inUse = e.optInt("open") > 0; if (inUse) wasUsed = true; tell() }
            "state" -> when (e.optString("state")) {
                "joining" -> set(State.JOINING)
                "joined" -> set(State.JOINED, e.optString("msg").ifEmpty { null })
                "failed" -> set(State.FAILED, e.optString("msg"))
                "ended" -> {   // here, or by them
                    invite?.let { prefs(this).edit().putString("over", it.id).apply() }
                    inUse = false; program = null; set(State.ENDED); finish()
                }
            }
        }
    }

    private fun ports() = send(JSONObject().put("cmd", "ports").put("adb", wireless.adb).put("pair", wireless.pair))

    private fun send(o: JSONObject) {
        val to = input ?: return
        try { to.write((o.toString() + "\n").toByteArray()); to.flush() } catch (_: Exception) {}
    }

    private fun end() {
        val p = program ?: return finish()
        send(JSONObject().put("cmd", "end"))
        // It says goodbye to the network first. Without an answer (no internet), it's over all the same.
        main.postDelayed({ if (program == p) heard(JSONObject().put("kind", "state").put("state", "ended")); p.destroy() }, 7000)
    }

    private fun finish() {
        wireless.stop()
        awake?.let { if (it.isHeld) it.release() }; awake = null; input = null
        if (state == State.ENDED) noBackupFilesDir.listFiles()?.forEach { if (it.name.startsWith("net-")) it.deleteRecursively() }
        stopForeground(STOP_FOREGROUND_REMOVE); stopSelf()
    }

    override fun onDestroy() {
        contentResolver.unregisterContentObserver(setting)
        try { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(network) } catch (_: Exception) {}
        wireless.stop(); program?.destroy(); program = null
        awake?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun show() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Phone help is on", NotificationManager.IMPORTANCE_LOW))
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, Session::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE)
        val n = Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.ic_phone).setColor(getColor(R.color.teal))
            .setContentTitle(if (inUse) "Someone is connected to this phone" else "Phone help is on")
            .setContentText(if (inUse) "They can see and use it. Stop it here any time." else "The person who sent you the app can connect. Stop it here any time.")
            .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(open)
            .addAction(Notification.Action.Builder(null as android.graphics.drawable.Icon?, "Stop", stop).build())
        if (Build.VERSION.SDK_INT >= 31) n.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE) else startForeground(1, n.build())
    }
}
