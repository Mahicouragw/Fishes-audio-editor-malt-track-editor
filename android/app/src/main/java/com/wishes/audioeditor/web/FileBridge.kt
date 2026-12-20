package com.wishes.audioeditor.web

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.webkit.WebViewAssetLoader
import java.io.File
import java.io.FileOutputStream

/**
 * Everything that moves a file between the page and the device.
 *
 * Two jobs the browser does for the web app and nobody hands to a WebView:
 *
 *  * `index.html` and its hashed assets are served from the APK itself over a
 *    real https origin (see [assetLoader]);
 *  * a `<a download>` on an export is intercepted and turned into a file in the
 *    app's own storage, offered to the user by the system share/save sheet.
 *
 * Without the second, the app's Export button would do nothing at all — the one
 * place where "everything should work" is most likely to break.
 */
class FileBridge(private val activity: Activity, private val webView: WebView) {

    val assetLoader: WebViewAssetLoader = WebViewAssetLoader.Builder()
        .setDomain(DOMAIN)
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(activity))
        .build()

    /**
     * DOWNLOADS an exported file straight into the device's public Downloads
     * folder — no share sheet, no picker, no "where did it go". On Android 10+
     * this goes through MediaStore (no permission needed); on older devices it
     * writes the public Downloads directory directly and, only if the system
     * refuses that, falls back to the share sheet so the file is never lost.
     *
     * The file keeps its own name; a name that already exists gets " (1)",
     * " (2)"… appended rather than overwriting anything.
     */
    fun downloadExport(base64: String, fileName: String, mimeType: String, onDone: (String) -> Unit) {
        val safeName = sanitiseFileName(fileName)
        val mime = mimeType.ifBlank { "application/octet-stream" }
        Thread {
            val result = try {
                val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.Q) {
                    downloadViaMediaStore(bytes, safeName, mime)
                } else {
                    downloadToPublicDir(bytes, safeName)
                }
            } catch (e: Exception) {
                "error:${e.message ?: "could not save the file"}"
            }
            activity.runOnUiThread {
                if (result.startsWith("ok:")) {
                    onDone(result)
                } else {
                    // Last resort: hand the file to the system save/share sheet
                    // so the export is never simply lost.
                    saveExport(base64, fileName, mimeType) { fallback ->
                        if (fallback.startsWith("ok:")) onDone("ok-share:$safeName") else onDone(fallback)
                    }
                }
            }
        }.start()
    }

    /** Android 10+: MediaStore.Downloads — the file appears in Files → Downloads. */
    private fun downloadViaMediaStore(bytes: ByteArray, safeName: String, mime: String): String {
        val resolver = activity.contentResolver
        val values = android.content.ContentValues().apply {
            put(android.provider.MediaStore.MediaColumns.DISPLAY_NAME, uniqueDownloadName(resolver, safeName))
            put(android.provider.MediaStore.MediaColumns.MIME_TYPE, mime)
            put(android.provider.MediaStore.MediaColumns.RELATIVE_PATH, android.os.Environment.DIRECTORY_DOWNLOADS)
            put(android.provider.MediaStore.MediaColumns.IS_PENDING, 1)
        }
        val uri = resolver.insert(android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: return "error:the device refused the download"
        try {
            resolver.openOutputStream(uri)?.use { out -> out.write(bytes) }
                ?: return "error:could not open the download folder"
            values.clear()
            values.put(android.provider.MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            return "error:${e.message ?: "could not write the file"}"
        }
        return "ok:$safeName"
    }

    /** Android 7-9: write the public Downloads directory directly. */
    private fun downloadToPublicDir(bytes: ByteArray, safeName: String): String {
        val dir = android.os.Environment.getExternalStoragePublicDirectory(android.os.Environment.DIRECTORY_DOWNLOADS)
        if (!dir.exists() && !dir.mkdirs()) return "error:could not open the download folder"
        val target = java.io.File(dir, uniqueDownloadName(dir, safeName))
        try {
            java.io.FileOutputStream(target).use { it.write(bytes) }
        } catch (e: Exception) {
            return "error:${e.message ?: "could not write the file"}"
        }
        // Make the media scanner see it right away.
        android.media.MediaScannerConnection.scanFile(activity, arrayOf(target.absolutePath), null, null)
        return "ok:$safeName"
    }

    /** "song.wav" exists → "song (1).wav", "song (2).wav"… (MediaStore variant). */
    private fun uniqueDownloadName(resolver: android.content.ContentResolver, safeName: String): String {
        var name = safeName
        var counter = 0
        val dot = safeName.lastIndexOf('.')
        val stem = if (dot > 0) safeName.substring(0, dot) else safeName
        val ext = if (dot > 0) safeName.substring(dot) else ""
        while (resolver.query(
                android.provider.MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                arrayOf(android.provider.MediaStore.MediaColumns._ID),
                "${android.provider.MediaStore.MediaColumns.DISPLAY_NAME} = ?",
                arrayOf(name),
                null,
            )?.use { it.count > 0 } == true
        ) {
            counter += 1
            name = "$stem ($counter)$ext"
        }
        return name
    }

    /** "song.wav" exists → "song (1).wav"… (plain directory variant). */
    private fun uniqueDownloadName(dir: java.io.File, safeName: String): String {
        var name = safeName
        var counter = 0
        val dot = safeName.lastIndexOf('.')
        val stem = if (dot > 0) safeName.substring(0, dot) else safeName
        val ext = if (dot > 0) safeName.substring(dot) else ""
        while (java.io.File(dir, name).exists()) {
            counter += 1
            name = "$stem ($counter)$ext"
        }
        return name
    }

    /**
     * Writes bytes handed over from JavaScript (an exported WAV/MP3) into a cache
     * file and starts the system save/share sheet. The file is deleted after the
     * receiving app has had time to read it, so nothing accumulates.
     */
    fun saveExport(base64: String, fileName: String, mimeType: String, onDone: (String) -> Unit) {
        val safeName = sanitiseFileName(fileName)
        val dir = File(activity.cacheDir, "exports").apply { mkdirs() }
        val target = File(dir, safeName)
        try {
            val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
            FileOutputStream(target).use { it.write(bytes) }
        } catch (e: Exception) {
            onDone("error:${e.message ?: "could not write the file"}")
            return
        }
        activity.runOnUiThread {
            try {
                val uri = androidx.core.content.FileProvider.getUriForFile(
                    activity,
                    "${activity.packageName}.exports",
                    target,
                )
                val share = Intent(Intent.ACTION_SEND).apply {
                    type = mimeType.ifBlank { "application/octet-stream" }
                    putExtra(Intent.EXTRA_STREAM, uri)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivity(Intent.createChooser(share, "Share $safeName"))
                onDone("ok:$safeName")
                webView.postDelayed({ runCatching { target.delete() } }, 120_000)
            } catch (e: Exception) {
                onDone("error:${e.message ?: "no app can save this file"}")
            }
        }
    }

    companion object {
        const val DOMAIN = "appassets.androidplatform.net"

        /**
         * Builds the picker the page asked for. Audio and video requests open the
         * document picker with the right MIME types rather than dumping the user
         * into a generic file browser.
         */
        fun createChooserIntent(params: WebChromeClient.FileChooserParams?): Intent {
            val contentTypes = params?.acceptTypes
                ?.mapNotNull { toMimeType(it) }
                ?.filter { it.isNotBlank() }
                ?.distinct()
                .orEmpty()
            val intent = when {
                params != null && params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE ->
                    Intent(Intent.ACTION_GET_CONTENT).apply { putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true) }
                contentTypes.isEmpty() -> Intent(Intent.ACTION_GET_CONTENT)
                else -> Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    type = if (contentTypes.size == 1) contentTypes.first() else "*/*"
                    if (contentTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, contentTypes.toTypedArray())
                }
            }
            intent.addCategory(Intent.CATEGORY_OPENABLE)
            return Intent.createChooser(intent, "Choose a file")
        }

        private fun toMimeType(accept: String): String? {
            val value = accept.trim()
            if (value.isEmpty()) return null
            return if (value.contains('/')) {
                value
            } else {
                MimeTypeMap.getSingleton().getMimeTypeFromExtension(value.removePrefix("."))
            }
        }

        fun sanitiseFileName(name: String): String {
            val base = name.substringAfterLast('/').substringAfterLast('\\')
            val cleaned = base.replace(Regex("[^A-Za-z0-9._ ()-]"), "_").trim()
            return if (cleaned.isBlank() || cleaned == "." || cleaned == "..") "wishes-export.bin" else cleaned
        }

        fun sanitiseResult(data: Intent?, resultCode: Int): Array<Uri>? {
            if (resultCode != Activity.RESULT_OK || data == null) return null
            val clip = data.clipData
            return if (clip != null) {
                Array(clip.itemCount) { clip.getItemAt(it).uri }
            } else {
                data.data?.let { arrayOf(it) }
            }
        }
    }
}
