package com.wishes.audioeditor.updates

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.util.Log
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest

/**
 * Everything that touches the downloaded update file lives here.
 *
 * Rules this class enforces:
 *  * the APK lives in `filesDir/updates`, **not** `cacheDir`: cache is
 *    reclaimable by the system at any moment, including while another process
 *    holds the content URI, and an evicted file is indistinguishable from a
 *    corrupt one ("There was a problem parsing the package");
 *  * nothing reaches the installer until the HTTP result, the byte count, the
 *    published SHA-256 (when one is published), the ZIP structure and the APK's
 *    own package/version/signature have all been checked;
 *  * a file that has been handed to the installer is kept until the installed
 *    app has actually caught up, the user dismisses the panel, or it goes stale
 *    — never deleted on a timer while the installer may still be reading it;
 *  * "install unknown apps" is requested only when the user starts an update.
 */
object UpdateManagerSite {

    const val UPDATES_DIR = "updates"
    const val APK_NAME = "update.apk"
    const val APK_MIME = "application/vnd.android.package-archive"

    /**
     * The updates directory inside private app storage.
     *
     * Deliberately not `cacheDir`: see the class comment. It is still private to
     * the app, so nothing lands in public storage and no storage permission is
     * involved.
     */
    fun updatesDirFile(context: Context): File = File(context.filesDir, UPDATES_DIR).apply { mkdirs() }

    fun apkFile(context: Context): File = File(updatesDirFile(context), APK_NAME)

    /** Removes the APK and the pending record together. */
    fun clearUpdate(context: Context) {
        val dir = updatesDirFile(context)
        runCatching { File(dir, APK_NAME).delete() }
        runCatching { File(dir, "$APK_NAME.part").delete() }
        UpdateStateSite.clear(dir)
    }
}

object UpdateManager {

    private const val TAG = "WishesUpdate"

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var downloadJob: Job? = null

    /**
     * How the APK is fetched. An interface so the manager can be tested without
     * a network, and so the redirect/partial-response rules are exercised
     * against a fake rather than against github.com.
     */
    interface Downloader {
        /** Returns the number of bytes written to [target]. */
        fun fetch(
            url: String,
            target: File,
            expectedSha256: String?,
            onProgress: (received: Long, declared: Long) -> Unit,
        ): Long
    }

    sealed interface Phase {
        data object Idle : Phase
        data class Downloading(val bytesRead: Long, val totalBytes: Long) : Phase {
            val percent: Int get() = if (totalBytes > 0) ((bytesRead * 100) / totalBytes).toInt() else -1
        }
        data class Verifying(val path: String) : Phase
        data class ReadyToInstall(val path: String) : Phase
        data class Failed(val message: String, val stage: String = "unknown") : Phase
        data object NeedInstallPermission : Phase
    }

    private val _phase = MutableStateFlow<Phase>(Phase.Idle)
    val phase: StateFlow<Phase> = _phase.asStateFlow()

    @Volatile
    private var awaitingInstallPermission = false

    @Volatile
    private var generation = 0

    /** Injectable for tests; the app always uses the real downloader. */
    var downloader: Downloader = RealDownloader()

    fun initialise(context: Context) {
        InstallResultReceiver.onReturnFromSettings = { ctx ->
            if (canInstallPackages(ctx)) awaitingInstallPermission = false
        }
        cleanupAtLaunch(context.applicationContext)
    }

    /**
     * Startup cleanup that respects a pending install.
     *
     * The old code deleted every APK on every launch, which is why a user whose
     * installer had not finished (or who came back to retry) found the file
     * gone. Now the file survives unless the update has already installed or the
     * hand-off is genuinely stale.
     */
    fun cleanupAtLaunch(context: Context) {
        val appContext = context.applicationContext
        scope.launch {
            runCatching {
                val dir = UpdateManagerSite.updatesDirFile(appContext)
                val pending = UpdateStateSite.read(dir)
                val installed = installedVersionCode(appContext) ?: 0L
                if (pending != null && installed >= pending.versionCode) {
                    log("cleanup", "installed $installed has caught up with offered ${pending.versionCode}")
                    UpdateManagerSite.clearUpdate(appContext)
                } else if (UpdateCleanup.canDeleteAtLaunch(pending?.handedOffAtMs, System.currentTimeMillis())) {
                    log("cleanup", "pending hand-off is stale; removing ${pending?.versionCode}")
                    UpdateManagerSite.clearUpdate(appContext)
                } else if (pending != null) {
                    // Keep the file, and say so in the only place a user looks.
                    log("cleanup", "keeping ${pending.versionName} hand-off from ${pending.handedOffAtMs}")
                    _phase.value = Phase.ReadyToInstall(UpdateManagerSite.apkFile(appContext).absolutePath)
                } else {
                    // No record: keep the file. The record is written before the
                    // hand-off, so its absence means this file is unexplained,
                    // not that it is safe to delete - and a wrong guess here
                    // breaks a retry.
                    val leftover = UpdateManagerSite.apkFile(appContext)
                    if (leftover.exists()) {
                        log("cleanup", "keeping update.apk with no pending record; the next update overwrites it")
                    }
                }
            }
        }
    }

    /**
     * Housekeeping for a foreground launch.
     *
     * [initialise] registers what must exist for the whole process; this only
     * decides what happens to a file left by a previous run, and is safe to call
     * on every activity creation.
     */
    fun onAppLaunched(context: Context) = cleanupAtLaunch(context)

    fun onResumed(context: Context) {
        if (awaitingInstallPermission && canInstallPackages(context)) awaitingInstallPermission = false
        // Coming back from the installer: if it worked, the installed version has
        // caught up and the file can go. If it did not, the file stays so Retry
        // works without downloading megabytes again.
        val appContext = context.applicationContext
        scope.launch {
            runCatching {
                val dir = UpdateManagerSite.updatesDirFile(appContext)
                val pending = UpdateStateSite.read(dir) ?: return@runCatching
                if ((installedVersionCode(appContext) ?: 0L) >= pending.versionCode) {
                    log("cleanup", "install completed at version ${pending.versionCode}")
                    UpdateManagerSite.clearUpdate(appContext)
                    _phase.value = Phase.Idle
                }
            }
        }
    }

    fun canInstallPackages(context: Context): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) context.packageManager.canRequestPackageInstalls() else true

    fun openInstallPermissionSettings(context: Context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            awaitingInstallPermission = true
            InstallResultReceiver.arm(context)
            val opened = runCatching {
                context.startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:${context.packageName}"),
                    ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
            }.isSuccess
            if (!opened) {
                runCatching {
                    context.startActivity(
                        Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                    )
                }
            }
        }
    }

    /**
     * Starts (or resumes) the download.
     *
     * [expectedSha256] is the published hash from the release manifest; when it
     * is present the file must match it before anything else happens.
     * [offeredVersionCode] is the version the manifest announced.
     */
    fun startDownload(
        context: Context,
        url: String,
        expectedSha256: String? = null,
        offeredVersionCode: Long = 0L,
        offeredVersionName: String = "",
    ): Boolean {
        val appContext = context.applicationContext
        if (!canInstallPackages(appContext)) {
            _phase.value = Phase.NeedInstallPermission
            openInstallPermissionSettings(context)
            return false
        }
        if (isDownloading()) return true
        val myGeneration = ++generation
        _phase.value = Phase.Downloading(0, 0)
        downloadJob = scope.launch {
            val target = UpdateManagerSite.apkFile(appContext)
            try {
                val received = downloader.fetch(url, target, expectedSha256) { read, declared ->
                    if (myGeneration == generation) _phase.value = Phase.Downloading(read, declared)
                }
                if (myGeneration != generation) return@launch
                _phase.value = Phase.Verifying(target.absolutePath)

                UpdateDownloader.validateArchive(target)?.let { throw it }
                val identity = validateIdentity(appContext, target)
                identity?.let { throw it }

                handOff(appContext, target, offeredVersionCode, offeredVersionName, myGeneration, received)
            } catch (e: UpdateFailure) {
                if (myGeneration == generation) fail(appContext, e)
            } catch (e: kotlinx.coroutines.CancellationException) {
                // A cancelled download is not a failure to report.
            } catch (e: SecurityException) {
                if (myGeneration == generation) {
                    fail(appContext, UpdateFailure(UpdateStage.STORAGE, "Android would not let the app save the update. Please try again.", e.message))
                }
            } catch (e: Exception) {
                if (myGeneration == generation) {
                    fail(appContext, UpdateFailure(UpdateStage.DOWNLOAD, "The update could not be downloaded. Check your connection and try again.", "${e.javaClass.simpleName}: ${e.message}"))
                }
            }
        }
        return true
    }

    /** Whether a download is genuinely in flight (a finished job is not). */
    fun isDownloading(): Boolean = downloadJob?.isActive == true

    fun cancelDownload(context: Context) {
        generation++
        downloadJob?.cancel()
        downloadJob = null
        UpdateManagerSite.clearUpdate(context)
        _phase.value = Phase.Idle
        log("cancel", "user cancelled; download removed")
    }

    /** Deletes the pending APK because the user dismissed the panel on purpose. */
    fun discardPending(context: Context): Boolean {
        val dir = UpdateManagerSite.updatesDirFile(context)
        val had = File(dir, UpdateManagerSite.APK_NAME).exists() || UpdateStateSite.read(dir) != null
        UpdateManagerSite.clearUpdate(context)
        _phase.value = Phase.Idle
        log("discard", "user dismissed the pending install; removed=$had")
        return had
    }

    /**
     * Hands the already-verified APK to the installer again.
     *
     * OEM installers return ambiguous or cancelled results without ever reading
     * the file, and Android does not report which. Re-downloading megabytes to
     * try again is bad manners when the file is still on disk and already
     * passed every check, so Retry re-hands it off.
     */
    fun retryPendingInstall(context: Context): Boolean {
        val dir = UpdateManagerSite.updatesDirFile(context)
        val pending = UpdateStateSite.read(dir) ?: return false
        val apk = File(dir, UpdateManagerSite.APK_NAME)
        if (!apk.isFile || apk.length() <= 0) return false
        val myGeneration = ++generation
        scope.launch {
            try {
                UpdateDownloader.validateArchive(apk)?.let { throw it }
                validateIdentity(context.applicationContext, apk)?.let { throw it }
                handOff(
                    context.applicationContext,
                    apk,
                    pending.versionCode,
                    pending.versionName,
                    myGeneration,
                    0L,
                )
            } catch (e: UpdateFailure) {
                fail(context.applicationContext, e)
            }
        }
        return true
    }

    /** Whether a verified APK is sitting on disk waiting to be installed again. */
    fun hasPendingInstall(context: Context): Boolean {
        val dir = UpdateManagerSite.updatesDirFile(context)
        return UpdateStateSite.read(dir) != null && File(dir, UpdateManagerSite.APK_NAME).isFile
    }

    private fun fail(context: Context, failure: UpdateFailure) {
        log(failure.stage.tag, failure.logLine())
        // A failed download is not a pending install, so its file goes. A failed
        // *hand-off* keeps the verified file: that is the retryable case, and
        // deleting it would force a re-download to retry.
        if (failure.stage != UpdateStage.INSTALLER) {
            UpdateManagerSite.clearUpdate(context)
        }
        _phase.value = Phase.Failed(failure.message, failure.stage.tag)
    }

    // ---------------------------------------------------------------- identity

    fun installedVersionCode(context: Context): Long? = runCatching {
        val info = context.packageManager.getPackageInfo(context.packageName, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }
    }.getOrNull()

    /** The SHA-256 of the installed app's signer certificate, or "" if unknown. */
    private fun installedSignerSha256(context: Context): String = runCatching {
        val pm = context.packageManager
        @Suppress("DEPRECATION")
        val pkg = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0L))
        } else {
            pm.getPackageInfo(context.packageName, 0)
        }
        val signer = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            pkg.signingInfo?.apkContentsSigners?.firstOrNull()
        } else {
            @Suppress("DEPRECATION")
            pkg.signatures?.firstOrNull()
        }
        signer?.let { sha256OfCertificate(it.toByteArray()) } ?: ""
    }.getOrDefault("")

    private fun sha256OfCertificate(bytes: ByteArray): String =
        MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun validateIdentity(context: Context, file: File): UpdateFailure? {
        val inspector = apkInspector ?: ::inspectApk
        val apk = inspector(context, file)
            ?: return UpdateFailure(
                UpdateStage.APK_IDENTITY,
                "The downloaded file could not be read as an app, so it was not installed. Please try again.",
                file.absolutePath,
            )
        return UpdateIdentity.check(
            apk = apk,
            installedPackage = context.packageName,
            installedVersionCode = installedVersionCode(context) ?: 0L,
            installedSignerSha256 = installedSignerSha256(context),
        )
    }

    /**
     * Reads package name, version code and signer **from the downloaded APK**.
     *
     * `getPackageArchiveInfo` parses the archive without installing it, which is
     * the only way to know what the installer is about to be asked to install.
     */
    fun inspectApk(context: Context, file: File): ApkIdentity? {
        val pm = context.packageManager
        val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            pm.getPackageArchiveInfo(
                file.absolutePath,
                PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
            )
        } else {
            @Suppress("DEPRECATION")
            pm.getPackageArchiveInfo(file.absolutePath, PackageManager.GET_SIGNING_CERTIFICATES)
        } ?: return null
        val signer = runCatching {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                info.signingInfo?.apkContentsSigners?.firstOrNull()
            } else {
                @Suppress("DEPRECATION")
                info.signatures?.firstOrNull()
            }
        }.getOrNull()
        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode
        } else {
            @Suppress("DEPRECATION")
            info.versionCode.toLong()
        }
        return ApkIdentity(
            packageName = info.packageName ?: return null,
            versionCode = versionCode,
            signerSha256 = signer?.let { sha256OfCertificate(it.toByteArray()) } ?: "",
        )
    }

    /** Overridable only for tests; the app always uses the real inspector. */
    @Volatile
    var apkInspector: ((Context, File) -> ApkIdentity?)? = null

    // ---------------------------------------------------------------- hand-off

    private fun handOff(
        context: Context,
        apk: File,
        offeredVersionCode: Long,
        offeredVersionName: String,
        myGeneration: Int,
        received: Long,
    ) {
        val dir = UpdateManagerSite.updatesDirFile(context)
        val versionCode = offeredVersionCode.takeIf { it > 0 } ?: (installedVersionCode(context) ?: 0L)
        // The record is written BEFORE the installer is started: if the process
        // dies while the installer is on screen, the next launch must know this
        // file is pending rather than delete it as a leftover.
        UpdateStateSite.write(dir, PendingInstall(versionCode, offeredVersionName, System.currentTimeMillis()))

        val uri = Uri.parse("content://${UpdateFileProvider.authority(context)}/${UpdateManagerSite.APK_NAME}")
        val intent = UpdateFileProvider.installIntent(context, uri)
        if (!UpdateFileProvider.canInstall(context, intent)) {
            fail(context, UpdateFailure(UpdateStage.INSTALLER, "This device has no app installer available, so the update cannot be opened."))
            return
        }
        val started = runCatching { context.startActivity(intent) }.isSuccess
        if (!started) {
            fail(context, UpdateFailure(
                UpdateStage.INSTALLER,
                "Android refused to open the installer. Allow app installs for this app and tap Retry.",
            ))
            return
        }
        log("handoff", "uri=$uri bytes=$received version=$versionCode/$offeredVersionName")
        _phase.value = Phase.ReadyToInstall(apk.absolutePath)
    }

    /** SHA-256 of a file, off the main thread. */
    suspend fun sha256(file: File): String = withContext(Dispatchers.IO) {
        UpdateChecks.sha256OfFile(file)
    }

    private fun log(stage: String, message: String) {
        Log.i(TAG, "[$stage] $message")
    }

    // ---------------------------------------------------------------- manifest

    data class Manifest(
        val versionName: String,
        val versionCode: Int,
        val title: String,
        val changelog: String,
        val apkUrl: String,
        val forceUpdate: Boolean,
        val sha256: String?,
    )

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

    // ------------------------------------------------------------------ legacy
    // Kept so existing tests and any external callers keep working.

    fun deleteLeftoverApks(context: Context): Int =
        deleteLeftoverApksIn(UpdateManagerSite.updatesDirFile(context))

    fun updatesDir(context: Context): File = UpdateManagerSite.updatesDirFile(context)

    fun apkFile(context: Context): File = UpdateManagerSite.apkFile(context)

    fun updatesDirIn(base: File): File = File(base, UpdateManagerSite.UPDATES_DIR).apply { mkdirs() }

    fun apkFileIn(dir: File): File = File(dir, UpdateManagerSite.APK_NAME)

    fun deleteLeftoverApksIn(dir: File): Int {
        if (!dir.isDirectory) return 0
        var removed = 0
        dir.listFiles()?.forEach { file ->
            if (file.isFile &&
                (file.name.endsWith(".apk", ignoreCase = true) || file.name.endsWith(".apk.part", ignoreCase = true))
            ) {
                if (file.delete()) removed++
            }
        }
        return removed
    }

    fun isNewer(remoteCode: Int, installedCode: Int): Boolean = remoteCode > installedCode
}
