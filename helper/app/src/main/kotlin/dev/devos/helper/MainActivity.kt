package dev.devos.helper

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.database.ContentObserver
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.WindowInsets
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView

/** The one screen: what this is, three steps, and Stop. Made for someone who has never opened Developer options. */
class MainActivity : Activity() {
    private lateinit var page: LinearLayout
    private val watch = object : ContentObserver(Handler(Looper.getMainLooper())) { override fun onChange(self: Boolean) = draw() }

    override fun onCreate(saved: Bundle?) {
        super.onCreate(saved)
        page = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(dp(20), dp(20), dp(20), dp(32)) }
        setContentView(ScrollView(this).apply {
            addView(page)
            setOnApplyWindowInsetsListener { v, i ->
                if (Build.VERSION.SDK_INT >= 30) { val b = i.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout()); v.setPadding(b.left, b.top, b.right, b.bottom) }
                i
            }
        })
    }

    override fun onResume() {
        super.onResume()
        Session.onChange = { draw() }
        for (s in listOf(Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, "adb_wifi_enabled")) contentResolver.registerContentObserver(Settings.Global.getUriFor(s), false, watch)
        draw()
    }

    override fun onPause() { super.onPause(); Session.onChange = null; contentResolver.unregisterContentObserver(watch) }

    private fun draw() {
        page.removeAllViews()
        text("Let someone help with this phone", 24f, bold = true)
        text("The person who sent you this app will be able to see and use this phone from their computer, to find out what's wrong with it. " +
            "They can do that only while this is on. Stop it any time, here or in the notification.")
        val invite = Invite.of(this)
        when {
            Build.VERSION.SDK_INT < 30 -> return card { text("This phone has Android ${Build.VERSION.RELEASE}. This needs Android 11 or newer, so it won't work here. Tell the person who sent you the app.", into = this) }
            invite == null -> return card { text("This copy of the app has no invitation in it. Ask the person who sent it for a new one.", into = this) }
            Session.over(this, invite) -> return card {
                text("It's over", 18f, bold = true, into = this)
                text("Nobody can connect to this phone through this app any more. To do it again, ask for a new app.", into = this)
                if (Wireless.on(this@MainActivity)) {
                    text("Wireless debugging is still on. You don't need it any more: turn it off.", into = this)
                    button("Open Developer options", this) { developerOptions() }
                }
                text("You can delete this app.", into = this)
            }
        }

        val s = Session.state
        if (s == Session.State.JOINED && Session.wasUsed) card(strong = true) {
            text(if (Session.inUse) "They are connected now" else "They were connected, and can connect again", 18f, bold = true, into = this)
            text("They can see and use this phone. You can keep using it too.", into = this)
        }

        val on = Wireless.on(this)
        card {
            step(1, "Turn on Wireless debugging", on)
            if (!on) {
                if (!Wireless.developer(this@MainActivity)) {
                    text("First, Android has to show its Developer options. Tap the button, find “Build number” and tap it 7 times. On some phones it's under “Software information” or “Version”. Then come back here.", into = this)
                    button("Open About phone", this) { open(Settings.ACTION_DEVICE_INFO_SETTINGS) }
                } else if (!wifi()) {
                    text("Connect this phone to Wi-Fi first. It doesn't work on mobile data.", into = this)
                    button("Open Wi-Fi", this) { open(Settings.ACTION_WIFI_SETTINGS) }
                } else {
                    text("Tap the button, find “Wireless debugging” in the list and turn it on. If it asks about this network, tap Allow. Then come back here.", into = this)
                    button("Open Developer options", this) { developerOptions() }
                }
            }
        }
        card {
            step(2, "Let them connect", s == Session.State.JOINED)
            when (s) {
                Session.State.JOINING -> text("Connecting. This takes up to a minute.", into = this)
                Session.State.JOINED -> text(if (Session.message != null) "Ready. Their computer isn't there at the moment." else "Ready. Tell them you tapped Start.", into = this)
                Session.State.FAILED -> {
                    text("It didn't work: ${Session.message}", into = this)
                    text("Check the internet on this phone and try again. If it says something about a key, ask them for a new app.", into = this)
                    button("Try again", this) { start() }
                }
                else -> button("Start", this, main = true) { start() }
            }
        }
        card {
            step(3, "Read them the code", Session.wasUsed)
            if (!Session.wasUsed) {
                text("When they ask for it: open Developer options and tap the words “Wireless debugging” (not the switch), then “Pair device with pairing code”. " +
                    "Read them the 6 numbers. Leave that box open until they say it worked.", into = this)
                button("Open Developer options", this) { developerOptions() }
            }
        }
        if (s != Session.State.OFF && s != Session.State.ENDED) button("Stop", page, stop = true) { Session.stop(this) }
    }

    private fun start() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)   // for the Stop button; it works without
        Session.start(this)
    }

    private fun wifi(): Boolean {
        val cm = getSystemService(ConnectivityManager::class.java)
        @Suppress("DEPRECATION")
        return cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true }
    }

    private fun open(action: String) = try { startActivity(Intent(action)) } catch (_: ActivityNotFoundException) { startActivity(Intent(Settings.ACTION_SETTINGS)) }
    private fun developerOptions() {
        // The list is long: Android's own Settings scrolls to the one named here, others open at the top.
        val args = Bundle().apply { putString(":settings:fragment_args_key", "toggle_adb_wireless") }
        try { startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).putExtra(":settings:fragment_args_key", "toggle_adb_wireless").putExtra(":settings:show_fragment_args", args)) }
        catch (_: ActivityNotFoundException) { startActivity(Intent(Settings.ACTION_SETTINGS)) }
    }

    // ---- What the page is made of ----

    private fun dp(n: Int) = (n * resources.displayMetrics.density).toInt()
    private fun attr(id: Int): Int = TypedValue().let { theme.resolveAttribute(id, it, true); if (it.resourceId != 0) getColor(it.resourceId) else it.data }
    private val teal get() = getColor(R.color.teal)

    private fun text(s: String, size: Float = 16f, bold: Boolean = false, into: LinearLayout = page) {
        into.addView(TextView(this).apply {
            text = s; textSize = size; setTextColor(attr(android.R.attr.textColorPrimary)); setLineSpacing(0f, 1.15f)
            if (bold) typeface = Typeface.DEFAULT_BOLD
        }, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) })
    }

    private fun card(strong: Boolean = false, fill: LinearLayout.() -> Unit) {
        val line = attr(android.R.attr.textColorPrimary)
        page.addView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL; setPadding(dp(16), dp(14), dp(16), dp(8))
            background = GradientDrawable().apply { cornerRadius = dp(14).toFloat()
                if (strong) { setColor(Color.argb(36, 15, 118, 110)); setStroke(dp(2), teal) } else setStroke(dp(1), Color.argb(60, Color.red(line), Color.green(line), Color.blue(line))) }
            fill()
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(12) })
    }

    private fun LinearLayout.step(n: Int, title: String, done: Boolean) = text(if (done) "✓  $title" else "$n.  $title", 18f, bold = true, into = this)

    private fun button(label: String, into: LinearLayout, main: Boolean = false, stop: Boolean = false, tap: () -> Unit) {
        into.addView(Button(this).apply {
            text = label; isAllCaps = false; textSize = 16f; minHeight = dp(48)
            if (main || stop) { backgroundTintList = ColorStateList.valueOf(if (stop) Color.rgb(185, 28, 28) else teal); setTextColor(Color.WHITE) }
            setOnClickListener { tap() }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = if (stop) dp(16) else 0; bottomMargin = dp(6) })
    }
}
