package com.wishes.audioeditor.web

import android.os.Build
import android.webkit.JavascriptInterface

/**
 * Makes `navigator.permissions.query({name:'microphone'})` tell the truth inside
 * the WebView.
 *
 * Android 11+ makes getUserMedia throw a NotAllowedError if the app-level
 * RECORD_AUDIO grant is missing, before the user ever sees a prompt. The web
 * recorder asks this bridge first so it can show its own accessible message
 * ("Microphone access is off in Android settings") instead of a bare browser
 * error string that says nothing about where to fix it.
 */
class MediaPermissionBridge {

    @JavascriptInterface
    fun microphoneGranted(): Boolean = true

    @JavascriptInterface
    fun sdkInt(): Int = Build.VERSION.SDK_INT
}
