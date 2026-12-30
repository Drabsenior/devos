package dev.devos.devos_phone

import android.content.Intent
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
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "devos/sounds").setMethodCallHandler { call, result ->
            if (call.method == "play") result.success(Sounds.play(this, call.arguments as? String ?: "quiet")) else result.notImplemented()
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Sounds.createChannels(this)
    }
}
