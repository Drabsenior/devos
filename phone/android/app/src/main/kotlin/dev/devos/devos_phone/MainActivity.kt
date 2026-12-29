package dev.devos.devos_phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    private var memo: MethodChannel? = null

    /** A tap on the voice memo's notification, or its Stop. */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action == MemoNotice.OPEN) memo?.invokeMethod("open", null)
        if (intent.action == MemoNotice.STOP) memo?.invokeMethod("stop", null)
    }

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        memo = MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "devos/memo").apply {
            setMethodCallHandler { call, result ->
                when (call.method) {
                    "show" -> MemoNotice.show(this@MainActivity, call.argument<String>("label") ?: "", call.argument<Number>("since")!!.toLong())
                    "hide" -> MemoNotice.hide(this@MainActivity)
                    else -> return@setMethodCallHandler result.notImplemented()
                }
                result.success(null)
            }
        }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "devos/run").setMethodCallHandler { call, result ->
            // Back on Home while a voice memo records: leave the app without closing it.
            if (call.method == "toBack") {
                moveTaskToBack(true)
                result.success(null)
            } else {
                @Suppress("UNCHECKED_CAST")
                RunOnPhone.handle(this, call.method, call.arguments as? Map<String, Any?>, result)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Notification channels (Android sets sound and pop-up per channel, and the user can change them in Settings):
        // "Reminders and approvals" pops up with the phone's sound; "Task finished" with DevOS's chime; "Updates" is quieter.
        val nm = getSystemService(NotificationManager::class.java)
        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build()
        nm.createNotificationChannel(NotificationChannel("reminders", "Reminders and approvals", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Note reminders, and tasks waiting for your Allow or Deny"
            setSound(sound, attrs)
            enableVibration(true)
        })
        nm.createNotificationChannel(NotificationChannel("updates", "Updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Automatic runs, usage warnings"
        })
        // A task finished or failed: DevOS's own chime (res/raw/devos_done.ogg), so it's told apart from other apps even
        // with the screen off (asked 2026-12-16). A channel's sound is fixed once made: a new sound needs a new channel id.
        val chime = Uri.parse("android.resource://$packageName/raw/devos_done")
        nm.createNotificationChannel(NotificationChannel("task_done", "Task finished", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "A task finished or failed: plays DevOS's chime"
            setSound(chime, attrs)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 180, 120, 180)
        })
    }
}
