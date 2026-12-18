allprojects {
    repositories {
        google()
        mavenCentral()
    }
}

val newBuildDir: Directory =
    rootProject.layout.buildDirectory
        .dir("../../build")
        .get()
rootProject.layout.buildDirectory.value(newBuildDir)

subprojects {
    val newSubprojectBuildDir: Directory = newBuildDir.dir(project.name)
    project.layout.buildDirectory.value(newSubprojectBuildDir)
}
subprojects {
    project.evaluationDependsOn(":app")
}

tasks.register<Delete>("clean") {
    delete(rootProject.layout.buildDirectory)
}

// Every plugin builds with the app's NDK (the one installed). whisper_ggml asks for NDK 29, a release candidate that
// Gradle would otherwise download and install into the Android SDK by itself (2026-12-18). whisper.cpp builds with 28.
subprojects {
    if (name != "app") {
        afterEvaluate {
            val android = extensions.findByName("android") ?: return@afterEvaluate
            val appNdk = project(":app").extensions.findByName("android")!!.javaClass.getMethod("getNdkVersion")
                .invoke(project(":app").extensions.findByName("android")) as String
            android.javaClass.getMethod("setNdkVersion", String::class.java).invoke(android, appNdk)
        }
    }
}
