package com.wishes.audioeditor.updates

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri

/**
 * The install request, described as plain data before it becomes an `Intent`.
 *
 * OEM installer builds disagree about where they read the URI grant from: some
 * use `Intent.data`, others only the `ClipData`. A grant that only one of them
 * can see looks like a missing file, and the installer reports it as
 * "There was a problem while parsing the package" — the same dialog as a
 * corrupt download.
 *
 * Splitting the request into [Spec] and then building the Intent *from* that
 * spec means the shape can be asserted by a plain JVM test (no Android, no
 * stubs) while production can still only ever build the Intent one way.
 */
data class InstallSpec(
    val action: String,
    val uri: String,
    /** The same URI again: some installers read only the clip. */
    val clipUri: String,
    val clipLabel: String,
    val mime: String,
    val flags: Int,
    /** Attribute the request to this app when an installer asks who sent it. */
    val notUnknownSource: Boolean,
)

/**
 * The rules that make an install request acceptable to every installer build,
 * separated from the Android objects so they are testable on the JVM.
 */
object InstallRequest {

    /** The URI read grant the installer needs to open the file. */
    const val PERMISSION_FLAGS = Intent.FLAG_GRANT_READ_URI_PERMISSION

    /** Always start the installer from this app's task. */
    const val ACTIVITY_FLAGS = Intent.FLAG_ACTIVITY_NEW_TASK

    /** `android.intent.action.VIEW`, spelled out for the reason above. */
    const val ACTION_VIEW = "android.intent.action.VIEW"

    /**
     * `application/vnd.android.package-archive`. A content URI typed `text/plain`
     * or a wildcard type is refused by some installers before they read a byte.
     */
    const val MIME = "application/vnd.android.package-archive"

    /** The one request this app ever makes. */
    fun spec(uri: String): InstallSpec = InstallSpec(
        // Literal, not `Intent.ACTION_VIEW`, so this file stays plain JVM code
        // and the spec can be asserted without Android on the classpath.
        action = ACTION_VIEW,
        uri = uri,
        clipUri = uri,
        clipLabel = UpdateManagerSite.APK_NAME,
        mime = MIME,
        flags = PERMISSION_FLAGS or ACTIVITY_FLAGS,
        notUnknownSource = true,
    )

    /**
     * Anything about a spec that an installer could reject outright.
     * An empty list means the request is well formed.
     */
    fun problems(spec: InstallSpec, authority: String): List<String> {
        require(authority.isNotBlank()) { "the update provider authority must be known" }
        val out = mutableListOf<String>()
        if (spec.action != ACTION_VIEW) out += "action must be VIEW"
        if (spec.uri.isBlank()) out += "the installer needs the file in Intent.data"
        if (spec.clipUri != spec.uri) out += "Intent.data and ClipData must carry the same file"
        if (spec.mime != MIME) out += "the file must be typed $MIME"
        if (spec.flags and PERMISSION_FLAGS == 0) out += "FLAG_GRANT_READ_URI_PERMISSION is required"
        if (spec.flags and ACTIVITY_FLAGS == 0) out += "FLAG_ACTIVITY_NEW_TASK is required"
        // Parsed as text, not with `Uri.parse`: this function is plain JVM code
        // so it can be tested without Android, and `Uri` is an Android class.
        // The shape it checks is the part of RFC 3986 that matters here.
        val scheme = spec.uri.substringBefore("://", missingDelimiterValue = "")
        val uriAuthority = spec.uri.substringAfter("://", missingDelimiterValue = "")
            .substringBefore('/')
            .substringBefore('?')
        if (scheme != "content") out += "the installer must be given a content:// URI"
        if (uriAuthority != authority) out += "the URI must come from this app's update provider"
        return out
    }

    /** Builds the real Intent from the spec. The only Intent construction site. */
    fun intent(spec: InstallSpec, uri: Uri): Intent = Intent(spec.action).apply {
        setDataAndType(uri, spec.mime)
        clipData = ClipData.newRawUri(spec.clipLabel, uri)
        addFlags(spec.flags)
        if (spec.notUnknownSource) putExtra(Intent.EXTRA_NOT_UNKNOWN_SOURCE, true)
    }

    /** Whether any activity on the device can handle the install Intent. */
    fun canInstall(context: Context, intent: Intent): Boolean =
        context.packageManager
            .queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
            .isNotEmpty()
}
