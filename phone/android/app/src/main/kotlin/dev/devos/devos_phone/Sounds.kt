package dev.devos.devos_phone

// How DevOS's notifications sound (asked 2026-12-26: "chime then voice", for everything, also with the app open): its
// chime, then a voice. The clips are res/raw/devos_*.ogg, made by phone/tool/make_sounds.sh. Android plays them for a
// notification it shows; with the app on screen it shows none, so the app plays the same sound beside its own pop-up.

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaRecorder
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri

object Sounds {
    /** By the companion's name for the sound (push.ts sends to the same ids). A channel keeps its first sound for good,
     *  so a new sound needs a new id here and there. */
    private class Kind(val channel: String, val name: String, val about: String, val clip: String?, val importance: Int)
    private val kinds = mapOf(
        "loud" to Kind("devos_needs_you_1", "Needs you", "Approvals, questions and reminders. The voice says \"DevOS needs you\"",
            "devos_needs_you", NotificationManager.IMPORTANCE_HIGH),
        "done" to Kind("devos_task_1", "Task finished", "A task finished or failed. The voice says \"DevOS, task update\"",
            "devos_task", NotificationManager.IMPORTANCE_HIGH),
        "quiet" to Kind("devos_updates_1", "Updates", "Automatic runs, usage warnings. The voice says \"DevOS\"",
            "devos_update", NotificationManager.IMPORTANCE_DEFAULT),
        "silent" to Kind("devos_silent_1", "At night", "What can wait until morning: no sound", null, NotificationManager.IMPORTANCE_LOW),
    )
    private val attrs: AudioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        // The ones before 2026-12-26: the phone's own sound, and the chime without a voice.
        for (old in listOf("reminders", "updates", "task_done")) nm.deleteNotificationChannel(old)
        for (k in kinds.values) nm.createNotificationChannel(NotificationChannel(k.channel, k.name, k.importance).apply {
            description = k.about
            if (k.clip == null) setSound(null, null)
            else setSound(Uri.parse("android.resource://${ctx.packageName}/raw/${k.clip}"), attrs)
            if (k.importance == NotificationManager.IMPORTANCE_HIGH) {
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 180, 120, 180)
            }
        })
    }

    private var playing: Ringtone? = null   // kept: a Ringtone nobody holds can stop halfway

    /** Play what a notification of this kind would: its channel's sound, so what was changed or turned off in Android's
     *  settings holds here too. As a notification sound it follows the phone's volume, silent mode and Do Not Disturb. */
    fun play(ctx: Context, sound: String): Boolean {
        val k = kinds[sound] ?: kinds.getValue("quiet")
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val ch = nm.getNotificationChannel(k.channel) ?: return false
        if (!nm.areNotificationsEnabled() || ch.importance < NotificationManager.IMPORTANCE_DEFAULT) return false
        val uri = ch.sound ?: return false
        // A voice memo is being recorded: the voice would end up in its words.
        val recording = ctx.getSystemService(AudioManager::class.java).activeRecordingConfigurations
            .any { it.clientAudioSource == MediaRecorder.AudioSource.MIC || it.clientAudioSource == MediaRecorder.AudioSource.DEFAULT }
        if (recording) return false
        // Several at once: the first is heard to its end; only something that needs you cuts in.
        if (playing?.isPlaying == true) { if (sound != "loud") return false; playing?.stop() }
        playing = RingtoneManager.getRingtone(ctx.applicationContext, uri)?.apply { audioAttributes = attrs; play() }
        return playing != null
    }
}
