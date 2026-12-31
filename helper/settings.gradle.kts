// The DevOS helper: a small Android app the developer sends to someone, so their Mac can reach that phone's wireless
// debugging from anywhere (ADR 0048). Built by `npm run build:helper` in companion/; the Mac puts the invitation in.
pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    id("com.android.application") version "8.11.1" apply false
    id("org.jetbrains.kotlin.android") version "2.2.20" apply false
}

dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "devos-helper"
include(":app")
