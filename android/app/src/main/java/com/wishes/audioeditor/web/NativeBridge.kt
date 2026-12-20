package com.wishes.audioeditor.web

import android.app.Activity
import android.os.Build
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.wishes.audioeditor.BuildConfig
import com.wishes.audioeditor.MainActivity
import com.wishes.audioeditor.updates.UpdateManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * The `window.WishesNative` object the update panel talks to.
 *
 * Every method is annotated and called from JavaScript, so the answers come back
 * through a single `window.wishesNativeReply(id, json)` callback rather than a
 * return value — the download is asynchronous and a blocking bridge call would
 * freeze the UI thread.
 *
 * Nothing here trusts the page: the APK URL always comes from the signed release
 * manifest that the page fetched, the file path is fixed, and the only directory
 * reachable from JavaScript is the private cache.
 */
class NativeBridge(
    private val activity: Activity,
    private val webView: WebView,
    private val fileBridge: FileBridge,
    private val requestMic: () -> Unit,
) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)

    @JavascriptInterface
    fun info(): String = JSONObject(
        mapOf(
            "versionName" to appVersionName(),
            "versionCode" to appVersionCode(),
            "packageName" to activity.packageName,
            "sdkInt" to Build.VERSION.SDK_INT,
            "manufacturer" to Build.MANUFACTURER,
            "model" to Build.MODEL,
            "canInstallPackages" to UpdateManager.canInstallPackages(activity),
            "debug" to BuildConfig.DEBUG,
        ),
    ).toString()

    /**
     * Fetches the version manifest and answers the page.
     *
     * The network call happens on an IO coroutine, NOT inside the bridge call:
     * `@JavascriptInterface` runs on the WebView's JavaBridge thread, and a
     * blocking HTTP request there (up to 24 s with the old timeouts) stalled the
     * bridge and could drop the answer entirely, which is what left the update
     * panel stuck on "Checking for updates…".
     *
     * The reply carries [requestId] so the page can route it to the check that
     * asked for it, even when several are in flight.
     */
    @JavascriptInterface
    fun checkForUpdate(manifestUrl: String, requestId: String) {
        scope.launch {
            val remote = runCatching { withContext(Dispatchers.IO) { fetchManifestText(manifestUrl) } }
                .getOrNull()
            reply(requestId) { client ->
                client.put("type", "check")
                client.put("requestId", requestId)
                if (remote == null) client.put("remote", JSONObject.NULL) else client.put("remote", remote)
            }
        }
    }

    /**
     * Starts the download.
     *
     * The published SHA-256 and the version code travel with the request: without
     * them the native side could only check the byte count, so a well-sized but
     * wrong file would still reach the installer. They are optional so an older
     * web bundle (or a manifest without a hash) keeps working.
     */
    @JavascriptInterface
    fun startUpdate(apkUrl: String, sha256: String?, versionCode: Int) {
        activity.runOnUiThread {
            UpdateManager.startDownload(
                activity,
                apkUrl,
                expectedSha256 = sha256?.takeIf { it.isNotBlank() },
                offeredVersionCode = versionCode.toLong(),
            )
            reply { it.put("type", "download-started") }
        }
    }

    @JavascriptInterface
    fun cancelUpdate() {
        UpdateManager.cancelDownload(activity)
        reply { it.put("type", "download-cancelled") }
    }

    @JavascriptInterface
    fun openInstallSettings() {
        UpdateManager.openInstallPermissionSettings(activity)
        reply { it.put("type", "install-settings") }
    }

    @JavascriptInterface
    fun canInstallPackages(): Boolean = UpdateManager.canInstallPackages(activity)

    /** Polled by the page ~4x a second while the download sheet is open. */
    @JavascriptInterface
    fun updateState(): String {
        val phase = UpdateManager.phase.value
        val json = JSONObject()
        when (phase) {
            UpdateManager.Phase.Idle -> json.put("state", "idle")
            is UpdateManager.Phase.Downloading -> json
                .put("state", "downloading")
                .put("bytes", phase.bytesRead)
                .put("total", phase.totalBytes)
                .put("percent", phase.percent)
            is UpdateManager.Phase.Verifying -> json.put("state", "verifying")
            is UpdateManager.Phase.ReadyToInstall -> json.put("state", "installing")
            is UpdateManager.Phase.NeedInstallPermission -> json.put("state", "need-permission")
            is UpdateManager.Phase.Failed -> json
                .put("state", "failed")
                .put("message", phase.message)
                // Machine-readable stage (download/http/size/hash/apk-format/
                // apk-identity/permission/installer/storage) so the panel can
                // say which part failed and the log survives in a bug report.
                .put("stage", phase.stage)
            else -> json.put("state", "idle")
        }
        return json.toString()
    }

    /**
     * Removes the pending APK because the user chose to, not because a timer
     * fired. Called when the panel is dismissed while an install is pending.
     */
    @JavascriptInterface
    fun deleteDownloadedUpdate(): Boolean = UpdateManager.discardPending(activity)

    /** True when a verified APK is on disk and can be installed without downloading again. */
    @JavascriptInterface
    fun hasPendingUpdate(): Boolean = UpdateManager.hasPendingInstall(activity)

    /** Installs the pending APK again (the Retry path after a cancelled install). */
    @JavascriptInterface
    fun openPendingUpdate(): Boolean =
        UpdateManager.retryPendingInstall(activity)

    @JavascriptInterface
    fun requestMicrophone() = requestMic()

    /**
     * Saves an exported file. The page passes base64 because a Blob cannot cross
     * the bridge; the export dialog only calls this when the app is inside the
     * shell.
     */
    /**
     * Downloads an exported file straight into the device's Downloads folder.
     * The page calls this for the Download button; the share sheet is only for
     * the explicit Share button.
     */
    @JavascriptInterface
    fun downloadExport(base64: String, fileName: String, mimeType: String, requestId: String) {
        fileBridge.downloadExport(base64, fileName, mimeType) { result ->
            webView.post {
                webView.evaluateJavascript(
                    "window.wishesNativeReply(${JSONObject.quote(requestId)}," +
                        "${JSONObject.quote(JSONObject().put("type", "download-export").put("result", result).toString())})",
                    null,
                )
            }
        }
    }

    @JavascriptInterface
    fun saveExport(base64: String, fileName: String, mimeType: String, requestId: String) {
        fileBridge.saveExport(base64, fileName, mimeType) { result ->
            webView.post {
                webView.evaluateJavascript(
                    "window.wishesNativeReply(${JSONObject.quote(requestId)}," +
                        "${JSONObject.quote(JSONObject().put("type", "save-export").put("result", result).toString())})",
                    null,
                )
            }
        }
    }

    private fun appVersionName(): String = try {
        activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: "0"
    } catch (e: Exception) {
        "0"
    }

    private fun appVersionCode(): Int = try {
        val info = activity.packageManager.getPackageInfo(activity.packageName, 0)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info.longVersionCode.toInt()
        } else {
            @Suppress("DEPRECATION")
            info.versionCode
        }
    } catch (e: Exception) {
        0
    }

    private fun fetchManifestText(url: String): String? {
        if (!url.startsWith("https://")) return null
        return try {
            val connection = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                connectTimeout = 12_000
                readTimeout = 12_000
                instanceFollowRedirects = true
                setRequestProperty("Accept", "application/json")
                setRequestProperty("Cache-Control", "no-cache")
                setRequestProperty("User-Agent", "WishesAudioEditor-Android")
            }
            try {
                if (connection.responseCode !in 200..299) null
                else connection.inputStream.bufferedReader().use { it.readText() }
            } finally {
                connection.disconnect()
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun reply(requestId: String? = null, build: (JSONObject) -> Unit) {
        val json = JSONObject()
        try {
            build(json)
        } catch (e: Exception) {
            json.put("type", "error").put("message", e.message ?: "native error")
        }
        if (requestId != null) json.put("requestId", requestId)
        val quoted = JSONObject.quote(json.toString())
        val id = if (requestId == null) "null" else JSONObject.quote(requestId)
        webView.post { webView.evaluateJavascript("window.wishesNativeReply($id, $quoted)", null) }
    }
}
