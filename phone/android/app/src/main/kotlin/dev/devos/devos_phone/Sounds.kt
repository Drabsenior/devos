package dev.devos.devos_phone

// How DevOS's notifications sound (also with the app open, asked 2026-12-26): a voice, with no chime or ring before it
// (asked 2027-01-01). The clips are res/raw/devos_*.ogg, made by phone/tool/make_sounds.sh. Android plays them for a
// notification it shows; with the app on screen it shows none, so the app plays the same sound beside its own pop-up.

import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.AudioRecordingConfiguration
import android.media.MediaRecorder
import android.media.Ringtone
import android.media.RingtoneManager
import android.net.Uri
import android.os.Handler
import android.os.Looper

object Sounds {
    /** By the companion's name for the sound (push.ts sends to the same ids). A channel keeps its first sound for good,
     *  so a new sound needs a new id here and there. */
    private class Kind(val channel: String, val name: String, val about: String, val clip: String?, val importance: Int)
    private val kinds = mapOf(
        "loud" to Kind("devos_needs_you_3", "Needs you", "Approvals, questions and reminders. The voice says \"DevOS needs you\"",
            "devos_needs_you", NotificationManager.IMPORTANCE_HIGH),
        "done" to Kind("devos_task_2", "Task finished", "A task finished or failed. The voice says \"DevOS, task update\"",
            "devos_task", NotificationManager.IMPORTANCE_HIGH),
        "quiet" to Kind("devos_updates_2", "Updates", "Automatic runs, usage warnings. The voice says \"DevOS\"",
            "devos_update", NotificationManager.IMPORTANCE_DEFAULT),
        "silent" to Kind("devos_silent_1", "At night", "What can wait until morning: no sound", null, NotificationManager.IMPORTANCE_LOW),
    )
    private val attrs: AudioAttributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()

    fun createChannels(ctx: Context) {
        val nm = ctx.getSystemService(NotificationManager::class.java)
        // The ones before: the phone's own sound and the chime without a voice (2026-12-26), "Needs you" with the short chime
        // (2026-12-31), the voice after a chime or a ring (2027-01-01).
        for (old in listOf("reminders", "updates", "task_done", "devos_needs_you_1", "devos_needs_you_2", "devos_task_1",
            "devos_updates_1")) nm.deleteNotificationChannel(old)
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

    private fun recording(configs: List<AudioRecordingConfiguration>) =
        configs.any { it.clientAudioSource == MediaRecorder.AudioSource.MIC || it.clientAudioSource == MediaRecorder.AudioSource.DEFAULT }

    private var watching = false
    /** A voice memo started while a sound plays would have it in its words, so it stops there. */
    private fun stopForRecording(am: AudioManager) {
        if (watching) return
        watching = true
        am.registerAudioRecordingCallback(object : AudioManager.AudioRecordingCallback() {
            override fun onRecordingConfigChanged(configs: List<AudioRecordingConfiguration>) { if (recording(configs)) playing?.stop() }
        }, Handler(Looper.getMainLooper()))
    }

    /** Play what a notification of this kind would: its channel's sound, so what was changed or turned off in Android's
     *  settings holds here too. As a notification sound it follows the phone's volume, silent mode and Do Not Disturb. */
    fun play(ctx: Context, sound: String): Boolean {
        val k = kinds[sound] ?: kinds.getValue("quiet")
        val nm = ctx.getSystemService(NotificationManager::class.java)
        val ch = nm.getNotificationChannel(k.channel) ?: return false
        if (!nm.areNotificationsEnabled() || ch.importance < NotificationManager.IMPORTANCE_DEFAULT) return false
        val uri = ch.sound ?: return false
        // A voice memo is being recorded: the voice would end up in its words.
        val am = ctx.getSystemService(AudioManager::class.java)
        if (recording(am.activeRecordingConfigurations)) return false
        stopForRecording(am)
        // Several at once: the first is heard to its end; only something that needs you cuts in.
        if (playing?.isPlaying == true) { if (sound != "loud") return false; playing?.stop() }
        playing = RingtoneManager.getRingtone(ctx.applicationContext, uri)?.apply { audioAttributes = attrs; play() }
        return playing != null
    }
}
