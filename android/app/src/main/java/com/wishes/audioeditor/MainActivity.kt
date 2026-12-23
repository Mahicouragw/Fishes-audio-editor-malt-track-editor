package com.wishes.audioeditor

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.ViewGroup
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import com.wishes.audioeditor.web.FileBridge
import com.wishes.audioeditor.web.MediaPermissionBridge
import com.wishes.audioeditor.web.NativeBridge
import com.wishes.audioeditor.updates.UpdateManager
import java.io.File

/**
 * Hosts the editor.
 *
 * The whole application is the same web bundle the browser loads, served from
 * `https://appassets.androidplatform.net/` through WebViewAssetLoader. That
 * origin choice matters: `file://` gets an opaque origin, which disables
 * IndexedDB (so every project would vanish), blocks ES modules, AudioWorklet and
 * getUserMedia. Over https, everything the app already does keeps working — the
 * projects, the samples, the recorder, the exports.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var container: FrameLayout
    private lateinit var fileBridge: FileBridge

    /** Set while a `<input type=file>` picker opened by the page is in flight. */
    private var pendingFileCallback: ValueCallback<Array<Uri>>? = null

    /**
     * Files shared INTO the app (system share sheet → Wishes Audio Editor).
     * Held as (display name, mime type, base64) until the page has installed
     * `window.wishesReceiveSharedFile`, then delivered — a share must never be
     * lost just because the WebView was still starting up.
     */
    private val pendingSharedFiles = mutableListOf<Triple<String, String, String>>()
    private var pageReady = false

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
            // Whatever the user chose, the page is told — the browser API inside
            // the WebView raises its own error if a permission is missing, and
            // the app shows its own accessible message for it.
            granted.forEach { (permission, isGranted) ->
                if (permission == Manifest.permission.RECORD_AUDIO) {
                    webView.evaluateJavascript(
                        "window.dispatchEvent(new CustomEvent('wishes:native-permission'," +
                            "{detail:{name:'microphone',granted:$isGranted}}))",
                        null,
                    )
                }
            }
        }

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val callback = pendingFileCallback
            pendingFileCallback = null
            if (callback == null) return@registerForActivityResult
            val uris = FileBridge.sanitiseResult(result.data, result.resultCode)
            callback.onReceiveValue(uris)
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        container = FrameLayout(this).apply {
            layoutParams = ViewGroup.LayoutParams(MATCH_PARENT, MATCH_PARENT)
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.wishes_background))
        }
        setContentView(container)

        webView = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.wishes_background))
        }
        container.addView(webView)

        // Keep the page clear of the status bar and the gesture bar without
        // letting a keyboard resize shift the transport controls around mid-take.
        ViewCompat.setOnApplyWindowInsetsListener(container) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            view.updatePadding(top = bars.top, bottom = bars.bottom, left = bars.left, right = bars.right)
            insets
        }

        configureWebView()

        fileBridge = FileBridge(this, webView)
        webView.addJavascriptInterface(NativeBridge(this, webView, fileBridge, ::requestMicPermission), "WishesNative")
        webView.addJavascriptInterface(MediaPermissionBridge(), "WishesMedia")

        // Cleans leftovers, but keeps a file whose install is still pending -
        // deleting it here is what made a cancelled install impossible to retry.
        UpdateManager.onAppLaunched(this)

        if (savedInstanceState == null) {
            webView.loadUrl(APP_URL)
        } else {
            webView.restoreState(savedInstanceState)
        }

        // A cold start from the share sheet carries the shared file(s) in the
        // launch intent itself.
        handleShareIntent(intent)
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.databaseEnabled = true
        // The editor stores real audio in IndexedDB; give it room.
        settings.setGeolocationEnabled(false)
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = false
        settings.allowContentAccess = true
        settings.allowFileAccessFromFileURLs = false
        settings.allowUniversalAccessFromFileURLs = false
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(false)
        settings.cacheMode = WebSettings.LOAD_DEFAULT
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            settings.safeBrowsingEnabled = true
        }
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        webView.webViewClient = WishesWebViewClient()
        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                params: FileChooserParams?,
            ): Boolean {
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = filePathCallback
                return try {
                    filePickerLauncher.launch(FileBridge.createChooserIntent(params))
                    true
                } catch (e: Exception) {
                    pendingFileCallback = null
                    filePathCallback?.onReceiveValue(null)
                    false
                }
            }

            override fun onPermissionRequest(request: android.webkit.PermissionRequest) {
                // Only the app's own origin may ask for the microphone on Android
                // 6–11; the app-level runtime grant is requested separately.
                val origin = request.origin?.toString().orEmpty()
                if (origin.startsWith(APP_ORIGIN) &&
                    request.resources.all { it == android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                ) {
                    request.grant(request.resources)
                } else {
                    request.deny()
                }
            }
        }
    }

    /** Serves the bundled app over https and keeps the page inside the app. */
    private inner class WishesWebViewClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            // Anything that is not the app's own origin is blocked outright. A
            // user should never be thrown out of the editor into a browser tab
            // showing a backend status page; there is no external page this app
            // needs to navigate to.
            return !url.startsWith(APP_ORIGIN)
        }

        override fun shouldInterceptRequest(
            view: WebView,
            request: WebResourceRequest,
        ): android.webkit.WebResourceResponse? {
            val url = request.url.toString()
            // The app shell does not let the page reach a status or docs page:
            // only the app origin (assets) and the sample/manifest hosts the
            // editor genuinely needs. Everything else gets an empty 403.
            if (url.startsWith(APP_ORIGIN)) {
                return fileBridge.assetLoader.shouldInterceptRequest(request.url)
            }
            if (isAllowedRemote(url)) return null
            return android.webkit.WebResourceResponse(
                "text/plain", "utf-8", java.io.ByteArrayInputStream(ByteArray(0)),
            ).apply { setStatusCodeAndReasonPhrase(403, "Blocked") }
        }

        override fun onPageFinished(view: WebView, url: String) {
            super.onPageFinished(view, url)
            pageReady = true
            // The web layer needs to know it is inside the shell before it asks
            // for anything native.
            view.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('wishes:native-ready'))",
                null,
            )
            // A share that arrived during cold start goes in now.
            view.post { flushSharedFiles() }
        }
    }

    /* ---------------------------------------------------------- share INTO the app */

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    /**
     * A share from any other app (Files, WhatsApp, a file manager…) hands us
     * content URIs. Read them off the main thread, then deliver each file to
     * the page, which imports it on its own track in Arrange mode.
     */
    private fun handleShareIntent(intent: Intent?) {
        if (intent == null) return
        when (intent.action) {
            Intent.ACTION_SEND -> {
                val uri = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableExtra(Intent.EXTRA_STREAM)
                }
                if (uri != null) readSharedUri(uri)
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val uris = if (Build.VERSION.SDK_INT >= 33) {
                    intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
                } else {
                    @Suppress("DEPRECATION")
                    intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
                }
                uris?.forEach { readSharedUri(it) }
            }
            Intent.ACTION_VIEW -> intent.data?.let { readSharedUri(it) }
        }
    }

    private fun readSharedUri(uri: Uri) {
        Thread {
            try {
                val mime = contentResolver.getType(uri) ?: "audio/*"
                var name = "shared audio"
                contentResolver.query(uri, null, null, null, null)?.use { cursor ->
                    val idx = cursor.getColumnIndex(android.provider.OpenableColumns.DISPLAY_NAME)
                    if (idx >= 0 && cursor.moveToFirst()) name = cursor.getString(idx) ?: name
                }
                val bytes = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: return@Thread
                runOnUiThread {
                    if (bytes.size > MAX_SHARED_FILE_BYTES) {
                        // Honest limit, said out loud in the page — never a
                        // silent drop.
                        webView.evaluateJavascript(
                            "window.dispatchEvent(new CustomEvent('wishes:shared-file-too-large'," +
                                "{detail:{name:${org.json.JSONObject.quote(name)}}}))",
                            null,
                        )
                    } else {
                        val base64 = android.util.Base64.encodeToString(bytes, android.util.Base64.NO_WRAP)
                        pendingSharedFiles.add(Triple(name, mime, base64))
                        flushSharedFiles()
                    }
                }
            } catch (_: Exception) {
                // A broken share (revoked permission, vanished file) must not
                // take the app down.
            }
        }.start()
    }

    /** Delivers queued shared files once the page's receiver exists. */
    private fun flushSharedFiles(attempt: Int = 0) {
        if (!pageReady || pendingSharedFiles.isEmpty()) return
        webView.evaluateJavascript("typeof window.wishesReceiveSharedFile === 'function'") { ready ->
            if (ready == "true") {
                val items = pendingSharedFiles.toList()
                pendingSharedFiles.clear()
                for ((name, mime, base64) in items) {
                    webView.evaluateJavascript(
                        "window.wishesReceiveSharedFile(" +
                            "${org.json.JSONObject.quote(name)}, " +
                            "${org.json.JSONObject.quote(mime)}, " +
                            "${org.json.JSONObject.quote(base64)})",
                        null,
                    )
                }
            } else if (attempt < 40) {
                // The receiver installs when the app mounts; wait for it.
                webView.postDelayed({ flushSharedFiles(attempt + 1) }, 500)
            }
        }
    }

    private fun requestMicPermission() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED
        ) {
            webView.evaluateJavascript(
                "window.dispatchEvent(new CustomEvent('wishes:native-permission'," +
                    "{detail:{name:'microphone',granted:true}}))",
                null,
            )
            return
        }
        permissionLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onPause() {
        super.onPause()
        // Stop the audio graph when the app goes to the background; Android may
        // kill the process and a half-written recording is worse than a clean stop.
        webView.onPause()
        webView.evaluateJavascript(
            "window.dispatchEvent(new CustomEvent('wishes:app-background'))",
            null,
        )
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        // Coming back from the "install unknown apps" screen, the user expects
        // the download to simply continue.
        UpdateManager.onResumed(this)
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        private const val MATCH_PARENT = ViewGroup.LayoutParams.MATCH_PARENT
        /** Shared-in files larger than this are refused with a spoken message. */
        private const val MAX_SHARED_FILE_BYTES = 64 * 1024 * 1024
        const val APP_ORIGIN = "https://appassets.androidplatform.net"
        const val APP_URL = "$APP_ORIGIN/index.html"

        /**
         * The only remote hosts the editor may reach, and why:
         *  * the three sample libraries, which the instrument studio streams from;
         *  * GitHub, for release assets (the update APK) and the version manifest.
         *
         * Everything else is refused, so a page can never sneak the user onto a
         * status page, an admin dashboard, or an arbitrary destination.
         */
        private val ALLOWED_HOSTS = listOf(
            "gleitz.github.io",
            "oramics.github.io",
            "raw.githubusercontent.com",
            "github.com",
            "objects.githubusercontent.com",
            "api.github.com",
            "mahicouragw.github.io",
        )

        fun isAllowedRemote(url: String): Boolean {
            if (!url.startsWith("https://")) return false
            val host = runCatching { java.net.URI(url).host.orEmpty().lowercase() }.getOrDefault("")
            return ALLOWED_HOSTS.any { host == it || host.endsWith(".$it") }
        }
    }
}
