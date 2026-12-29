package dev.devos.devos_phone

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Intent
import android.graphics.drawable.Icon
import android.os.Build

/**
 * The voice memo while you are outside DevOS (asked 2026-12-29: no recorder in sight, as ChatGPT has one): the recording's
 * notification, with the time running, what it is for, Stop, and a tap that opens it. On newer Android 16 it asks to be
 * shown in the status bar too. It takes the place of the plain one the recording service puts up (same id), so there is one.
 */
object MemoNotice {
    private const val ID = 1   // the record plugin's own (AudioRecordingService)
    private const val CHANNEL = "voice_memo"
    const val OPEN = "devos.OPEN_MEMO"
    const val STOP = "devos.STOP_MEMO"

    private fun to(a: Activity, action: String, code: Int): PendingIntent = PendingIntent.getActivity(
        a, code, Intent(a, MainActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)

    fun show(a: Activity, label: String, since: Long) {
        val nm = a.getSystemService(NotificationManager::class.java)
        // Silent, but on the lock screen and at the top of the shade.
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Voice memo", NotificationManager.IMPORTANCE_DEFAULT).apply {
            description = "While a voice memo records: the time, and Stop"
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
        })
        val n = Notification.Builder(a, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_devos)
            .setColor(a.getColor(R.color.devos_teal))
            .setContentTitle("Recording")
            .setContentText(label)
            .setWhen(since).setShowWhen(true).setUsesChronometer(true)
            .setOngoing(true).setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .setContentIntent(to(a, OPEN, 71))
            .addAction(Notification.Action.Builder(Icon.createWithResource(a, R.drawable.ic_stat_devos), "Stop", to(a, STOP, 72)).build())
        // In sight, not folded away under other apps' (seen 2026-12-29): from Android 16 QPR1 on, a place at the top and in the
        // status bar, which only one without a background colour gets; before that, a coloured one of a running service goes to the top.
        if (Build.VERSION.SDK_INT >= 36 && Build.VERSION.SDK_INT_FULL >= 3600001) n.extras.putBoolean("android.requestPromotedOngoing", true)
        else n.setColorized(true)
        nm.notify(ID, n.build())
    }

    fun hide(a: Activity) = a.getSystemService(NotificationManager::class.java).cancel(ID)
}
