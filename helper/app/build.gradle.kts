plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.devos.helper"
    compileSdk = 36
    defaultConfig {
        applicationId = "dev.devos.helper"
        minSdk = 26   // wireless debugging is Android 11 (30): on an older phone the app opens and says so
        targetSdk = 35
        versionCode = 1
        versionName = "1.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    // libguest.so is a program, not a library: Android has to unpack it so it can be started.
    packaging { jniLibs { useLegacyPackaging = true } }
    lint { checkReleaseBuilds = false }
}
