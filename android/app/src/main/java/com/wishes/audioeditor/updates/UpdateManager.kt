package com.wishes.audioeditor.updates

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

/**
 * Everything that touches the downloaded update file lives here.
 *
 * Rules this class enforces:
 *  * the APK is written only to `cacheDir/updates/update.apk` and is always
 *    overwritten by name, so `update(1).apk` can never appear;
 *  * the file is deleted on launch, after a successful hand-off to the installer,
 *    and whenever a download fails or is cancelled;
 *  * no download starts until "install unknown apps" is granted for this app,
 *    because that grant only applies to the process that requested it.
 */
object UpdateManager {

    private const val UPDATES_DIR = "updates"
    private const val APK_NAME = "update.apk"
    private const val CONNECT_TIMEOUT_MS = 15_000
    private const val READ_TIMEOUT_MS = 30_000
    /** An APK smaller than this cannot be a real build. */
    private const val MIN_APK_BYTES = 256 * 1024L
    private const val MAX_APK_BYTES = 300L * 1024 * 1024

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var downloadJob: Job? = null

    sealed interface Phase {
        data object Idle : Phase
        data class Downloading(val bytesRead: Long, val totalBytes: Long) : Phase {
            val percent: Int get() = if (totalBytes > 0) ((bytesRead * 100) / totalBytes).toInt() else -1
        }
        data class Verifying(val path: String) : Phase
        data class ReadyToInstall(val path: String) : Phase
        data class Failed(val message: String) : Phase
        data object NeedInstallPermission : Phase
    }

    private val _phase = MutableStateFlow<Phase>(Phase.Idle)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    /** True while the user is over in Settings granting the install permission. */
    @Volatile
    private var awaitingInstallPermission = false

    /** Bumped on every start so a stale response can never overwrite a newer one. */
    @Volatile
    private var generation = 0

    fun initialise(context: Context) {
        // Registered at app start, before any activity exists, so the
        // "returned from Settings" case is caught even after a process death.
        InstallResultReceiver.onReturnFromSettings = { context ->
            if (canInstallPackages(context)) awaitingInstallPermission = false
        }
        deleteLeftoverApksAsync(context.applicationContext)
    }

    fun onAppLaunched(context: Context) = deleteLeftoverApksAsync(context.applicationContext)

    fun onResumed(context: Context) {
        if (awaitingInstallPermission && canInstallPackages(context)) {
            awaitingInstallPermission = false
        }
    }

    /**
     * Deletes every `*.apk` in the private updates directory. Called on launch
     * and after a failed download. Runs off the main thread: a leftover file is
     * never worth a janky cold start.
     */
    fun deleteLeftoverApksAsync(context: Context) {
        val appContext = context.applicationContext
        scope.launch {
            runCatching { deleteLeftoverApks(appContext) }
            if (_phase.value is Phase.Failed) _phase.value = Phase.Idle
        }
    }

    /** Synchronous form, used by tests and by [deleteLeftoverApksAsync]. */
    fun deleteLeftoverApks(context: Context): Int = deleteLeftoverApksIn(updatesDir(context))

    fun updatesDir(context: Context): File = updatesDirIn(context.cacheDir)

    fun apkFile(context: Context): File = apkFileIn(updatesDir(context))

    /**
     * Directory-only variants, so the file rules can be unit-tested on the JVM
     * without an Android Context.
     */
    fun updatesDirIn(cacheDir: File): File = File(cacheDir, UPDATES_DIR).apply { mkdirs() }

    fun apkFileIn(dir: File): File = File(dir, APK_NAME)

    /**
     * Removes every `.apk` (and half-written `.part`) directly inside the
     * updates directory, and nothing else. Sub-directories are left alone, and a
     * missing directory is simply nothing to clean.
     */
    fun deleteLeftoverApksIn(dir: File): Int {
        if (!dir.isDirectory) return 0
        var removed = 0
        dir.listFiles()?.forEach { file ->
            if (file.isFile &&
                (file.name.endsWith(".apk", ignoreCase = true) ||
                    file.name.endsWith(".apk.part", ignoreCase = true))
            ) {
                if (file.delete()) removed++
            }
        }
        return removed
    }

    /** True when the published build is newer than the installed one. */
    fun isNewer(remoteCode: Int, installedCode: Int): Boolean = remoteCode > installedCode

    fun canInstallPackages(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.packageManager.canRequestPackageInstalls()
        } else {
            true
        }

    /** Opens the per-app "install unknown apps" screen. */
    fun openInstallPermissionSettings(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            awaitingInstallPermission = true
            InstallResultReceiver.arm(context)
            runCatching {
                context.startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${context.packageName}"),
                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }.onFailure {
                runCatching {
                    context.startActivity(
                        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES)
                            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }
            }
        }
    }

    /**
     * Starts (or resumes) the download. If the install permission is missing the
     * download does not start: doing it the other way round lets the browser
     * hand the installer a file it is then forbidden to open.
     */
    fun startDownload(context: Context, url: String): Boolean {
        val appContext = context.applicationContext
        if (!canInstallPackages(appContext)) {
            _phase.value = Phase.NeedInstallPermission
            openInstallPermissionSettings(context)
            return false
        }
        if (downloadJob?.isActive == true) return true
        val myGeneration = ++generation
        _phase.value = Phase.Downloading(0, 0)
        downloadJob = scope.launch {
            val target = apkFile(appContext)
            try {
                val total = withContext(Dispatchers.IO) { download(url, target, myGeneration) }
                if (myGeneration != generation) return@launch
                if (target.length() < MIN_APK_BYTES) {
                    throw IOException("The downloaded file is only ${target.length()} bytes — that is not an app. Please try again.")
                }
                if (total > 0 && target.length() != total) {
                    // A truncated APK fails to parse in the installer with a
                    // useless message; catch it here instead.
                    throw IOException("The download stopped early (${target.length()} of $total bytes). Please try again.")
                }
                _phase.value = Phase.Verifying(target.absolutePath)
                launchInstaller(appContext, target, myGeneration)
            } catch (e: IOException) {
                if (myGeneration == generation) fail(target, e.message ?: "The download failed. Check your connection and try again.")
            } catch (e: SecurityException) {
                if (myGeneration == generation) fail(target, "Android would not let the app save the update. Please try again.")
            } catch (e: Exception) {
                if (myGeneration == generation) fail(target, e.message ?: "The update could not be downloaded.")
            }
        }
        return true
    }

    fun cancelDownload(context: Context) {
        generation++
        downloadJob?.cancel()
        downloadJob = null
        runCatching { apkFile(context).delete() }
        _phase.value = Phase.Idle
    }

    private fun fail(target: File, message: String) {
        runCatching { target.delete() }
        _phase.value = Phase.Failed(message)
    }

    /**
     * Streams the APK into `update.apk`, overwriting whatever was there.
     *
     * The file is written to a temporary name and renamed at the end so a kill
     * mid-download cannot leave a half-written `update.apk` that looks valid.
     * `FileOutputStream` truncates by default, which is what keeps the name
     * stable instead of producing `update(1).apk`.
     */
    private fun download(url: String, target: File, myGeneration: Int): Long {
        val tmp = File(target.parentFile, "$APK_NAME.part")
        runCatching { tmp.delete() }
        val connection = (URL(url).openConnection() as HttpURLConnection).apply {
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            instanceFollowRedirects = true
            setRequestProperty("Accept", "application/vnd.android.package-archive,application/octet-stream")
            // GitHub release assets redirect to a CDN; a browser-ish UA keeps
            // every host on the path happy.
            setRequestProperty("User-Agent", "WishesAudioEditor-Android")
        }
        try {
            val status = connection.responseCode
            if (status !in 200..299) {
                throw IOException("The server answered $status. There may be no APK published for this version yet.")
            }
            val declared = connection.contentLengthLong
            if (declared > MAX_APK_BYTES) throw IOException("That download is too large to be an app.")
            var read = 0L
            FileOutputStream(tmp).use { out ->
                connection.inputStream.use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        if (myGeneration != generation) throw IOException("Cancelled")
                        val n = input.read(buffer)
                        if (n < 0) break
                        out.write(buffer, 0, n)
                        read += n
                        _phase.value = Phase.Downloading(read, declared)
                    }
                }
                out.flush()
                out.fd.sync()
            }
            if (!tmp.renameTo(target)) {
                // Some filesystems refuse a rename over an existing file.
                runCatching { target.delete() }
                if (!tmp.renameTo(target)) throw IOException("The update could not be saved on this device.")
            }
            return declared
        } finally {
            runCatching { tmp.delete() }
            connection.disconnect()
        }
    }

    /**
     * Hands the APK to the package installer. The FileProvider URI is generated
     * for `cacheDir/updates/update.apk` — the only path `file_paths.xml`
     * exposes — and read permission is granted for this one Intent only.
     */
    private fun launchInstaller(context: Context, apk: File, myGeneration: Int) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        if (!uri.scheme.equals("content", ignoreCase = true)) {
            fail(apk, "The update file could not be shared with the installer.")
            return
        }
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            intent.putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
            intent.setClipData(android.content.ClipData.newRawUri("update.apk", uri))
        }
        runCatching { context.startActivity(intent) }.onFailure {
            fail(apk, "No package installer is available on this device.")
            return
        }
        _phase.value = Phase.ReadyToInstall(apk.absolutePath)

        // The installer reads the file in another process. Give it time to start,
        // then delete: a leftover APK is exactly the storage bloat this feature
        // exists to avoid. If the user cancels the install, the only loss is a
        // re-download; keeping the file would be worse.
        scope.launch {
            delay(15_000)
            if (myGeneration == generation) {
                runCatching { apk.delete() }
                _phase.value = Phase.Idle
            }
        }
    }

    /** SHA-256 of the downloaded file, surfaced so a release page can publish it. */
    suspend fun sha256(file: File): String = withContext(Dispatchers.IO) {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
                val n = input.read(buffer)
                if (n < 0) break
                digest.update(buffer, 0, n)
            }
        }
        digest.digest().joinToString("") { "%02x".format(it) }
    }

    /** Parsed `version.json`, used by the native check and by tests. */
    data class Manifest(
        val versionName: String,
        val versionCode: Int,
        val title: String,
        val changelog: String,
        val apkUrl: String,
        val forceUpdate: Boolean,
        val sha256: String?,
    )

    /**
     * Android's `org.json` is a stub on the JVM (it throws "not mocked" under a
     * plain unit test), so this reads the JSON into transport-safe `String?`
     * fields and hands the rules to [manifestFrom]. That keeps the interesting
     * part — which manifests are acceptable — testable on the JVM.
     */
    fun parseManifest(json: String): Manifest {
        val obj = JSONObject(json)
        return manifestFrom(
            versionCode = if (obj.has("version_code")) obj.optInt("version_code", -1) else null,
            versionName = obj.optString("version_name").ifBlank { null },
            title = obj.optString("title").ifBlank { null },
            changelog = obj.optString("changelog").ifBlank { null },
            apkUrl = obj.optString("apk_url").ifBlank { null },
            forceUpdate = obj.optBoolean("force_update", false),
            sha256 = obj.optString("sha256").ifBlank { null },
        )
    }

    /**
     * The rules, independent of any JSON library.
     *
     * A manifest must name a positive version code and an https download:
     * anything else would either make every launch pop a panel that can never be
     * satisfied, or fetch executable code over plain http.
     */
    fun manifestFrom(
        versionCode: Int?,
        versionName: String?,
        title: String?,
        changelog: String?,
        apkUrl: String?,
        forceUpdate: Boolean,
        sha256: String?,
    ): Manifest {
        requireNotNull(versionCode) { "version.json has no usable version_code" }
        require(versionCode > 0) { "version.json has no usable version_code" }
        requireNotNull(apkUrl) { "version.json has no apk_url" }
        require(apkUrl.startsWith("https://")) { "version.json apk_url must be an https URL" }
        return Manifest(
            versionName = versionName ?: versionCode.toString(),
            versionCode = versionCode,
            title = title ?: "Update to the latest version",
            changelog = changelog ?: "",
            apkUrl = apkUrl,
            forceUpdate = forceUpdate,
            sha256 = sha256,
        )
    }
}
