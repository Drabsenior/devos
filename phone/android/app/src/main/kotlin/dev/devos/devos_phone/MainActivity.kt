package dev.devos.devos_phone

import android.os.Bundle
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel

class MainActivity : FlutterActivity() {
    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "devos/run").setMethodCallHandler { call, result ->
            @Suppress("UNCHECKED_CAST")
            RunOnPhone.handle(this, call.method, call.arguments as? Map<String, Any?>, result)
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
