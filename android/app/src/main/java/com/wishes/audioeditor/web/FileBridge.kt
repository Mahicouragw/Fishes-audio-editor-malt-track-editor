package com.wishes.audioeditor.web

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.MimeTypeMap
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import com.wishes.audioeditor.MainActivity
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
 *    app's own storage, offered to the user by the system share/SAF sheet.
 *
 * Without the second, the app's Export button would do nothing at all — the one
 * place where "everything should work" is most likely to break.
 */
class FileBridge(private val activity: Activity, private val webView: WebView) {

    val assetLoader: WebViewAssetLoader = WebViewAssetLoader.Builder()
        .setDomain(DOMAIN)
        .addPathHandler("/", WebViewAssetLoader.AssetsPathHandler(activity))
        .build()

    fun createChooserIntent(params: WebChromeClient.FileChooserParams?): Intent {
        val contentTypes = params?.acceptTypes?.mapNotNull { toMimeType(it) }?.filter { it.isNotBlank() }
        val intent = if (params?.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) {
            Intent(Intent.ACTION_GET_CONTENT).apply { putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true) }
        } else if (contentTypes.isNullOrEmpty()) {
            Intent(Intent.ACTION_GET_CONTENT)
        } else {
            // ACTION_OPEN_DOCUMENT keeps the audio catalog, the video picker and
            // the file browser out of the way when the app asks for audio.
            Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = if (contentTypes.size == 1) contentTypes.first() else "*/*"
                if (contentTypes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, contentTypes.toTypedArray())
            }
        }
        intent.addCategory(Intent.CATEGORY_OPENABLE)
        intent.putExtra(Intent.EXTRA_LOCAL_ONLY, false)
        return Intent.createChooser(intent, "Choose a file")
    }

    /**
     * Writes bytes handed over from JavaScript (exported WAV/MP3) into a cache
     * file and starts the system save/share sheet. The file is deleted as soon
     * as the user picks a destination, so nothing accumulates.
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
                activity.startActivity(Intent.createChooser(share, "Save or share $safeName"))
                onDone("ok:$safeName")
                // Give the receiving app time to read the URI, then clean up.
                webView.postDelayed({ runCatching { target.delete() } }, 120_000)
            } catch (e: Exception) {
                onDone("error:${e.message ?: "no app can save this file"}")
            }
        }
    }

    private fun toMimeType(accept: String): String? {
        val value = accept.trim()
        if (value.isEmpty()) return null
        return when {
            value.contains('/') -> value
            else -> MimeTypeMap.getSingleton().getMimeTypeFromExtension(value.removePrefix("."))
        }
    }

    companion object {
        const val DOMAIN = "appassets.androidplatform.net"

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
