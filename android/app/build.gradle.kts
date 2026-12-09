import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

/**
 * Version numbers are read from two places so they can never disagree with the
 * web bundle or the update manifest:
 *
 *  - `versionCode`  comes from the CI run (increments on every APK build, which
 *                   Android requires for an in-place upgrade to be accepted).
 *  - `versionName`  comes from `app-version.properties`, the same file the
 *                   TypeScript side reads at build time.
 *
 * Locally, both fall back to the properties file / commit count, so a
 * `./gradlew assembleRelease` on a laptop behaves like CI.
 */
val appVersionProps = Properties().apply {
    val f = rootProject.file("../app-version.properties")
    if (f.exists()) f.inputStream().use { load(it) }
}
val appVersionName: String = appVersionProps.getProperty("versionName", "1.0.0")
val appVersionCode: Int = (System.getenv("VERSION_CODE") ?: appVersionProps.getProperty("versionCode", "1"))
    .toIntOrNull() ?: 1

android {
    namespace = "com.wishes.audioeditor"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.wishes.audioeditor"
        minSdk = 24
        targetSdk = 34
        versionCode = appVersionCode
        versionName = appVersionName
        resourceConfigurations += listOf("en")
    }

    signingConfigs {
        create("release") {
            // Committed on purpose: see android/tools/gen_keystore.py. Android
            // only installs an update in place when the signing key matches the
            // installed app, so this key must outlive every release.
            val ksFile = rootProject.file("keystore/wishes-release.p12")
            if (ksFile.exists()) {
                storeFile = ksFile
                // PKCS#12 is a public standard that this machine can write
                // without keytool; see android/tools/gen_keystore.py.
                storeType = "PKCS12"
                storePassword = System.getenv("WSH_KS_PASS") ?: "wishes-audio-editor"
                keyAlias = System.getenv("WSH_KS_ALIAS") ?: "wishes"
                keyPassword = System.getenv("WSH_KS_PASS") ?: "wishes-audio-editor"
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            signingConfig = signingConfigs.getByName("release")
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Sign with every scheme Android understands. v2 is what modern
            // installers check, v3 powers key rotation, and v1 is kept so an old
            // device on API 24 can still verify the package.
            //
            // Set on the config object itself: `signingConfig` is a mutable
            // property, so Kotlin cannot smart-cast it for a direct call.
            signingConfigs.getByName("release").apply {
                enableV1Signing = true
                enableV2Signing = true
                enableV3Signing = true
            }
        }
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }

    buildFeatures { buildConfig = true }

    packaging {
        resources.excludes += setOf("META-INF/*.kotlin_module", "DebugProbesKt.bin")
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    // Each redirect hop must expose its own status and Content-Length. On a
    // cross-host redirect HttpURLConnection rebuilds the connection and drops
    // the entity length, which silently disabled every byte check.
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:okhttp:4.12.0")
}
