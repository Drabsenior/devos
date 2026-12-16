package dev.devos.devos_phone

import android.app.NotificationChannel
import android.app.NotificationManager
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity

class MainActivity : FlutterActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Two notification channels (Android sets sound and pop-up per channel, and the user can change them in Settings):
        // "Reminders and approvals" pops up with a sound; "Updates" (finished, failed, usage) is quieter.
        val nm = getSystemService(NotificationManager::class.java)
        val sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
        val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION).build()
        nm.createNotificationChannel(NotificationChannel("reminders", "Reminders and approvals", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Note reminders, and tasks waiting for your Allow or Deny"
            setSound(sound, attrs)
            enableVibration(true)
        })
        nm.createNotificationChannel(NotificationChannel("updates", "Updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "Tasks finished or failed, usage warnings"
        })
    }
}
