package com.wishes.audioeditor.updates

/**
 * Every way an update can fail, and the message the user is shown for each.
 *
 * The installer's own "There was a problem parsing the package" is the same
 * dialog for a truncated file, a wrong-signature APK, a full disk and a missing
 * permission — which is useless both to the user and to whoever has to fix it.
 * Nothing reaches Android's package installer unless it has already passed the
 * checks below, so if that dialog ever appears again the file is not to blame.
 *
 * [stage] is the machine-readable half: it is logged, returned to the web layer
 * and survives in the bug report. [message] is what a person reads.
 */
data class UpdateFailure(
    val stage: UpdateStage,
    /**
     * Always overridden: [Throwable.message] is the same value, so
     * `catch (e: Exception) { e.message }` and the panel show one string.
     */
    override val message: String,
    val detail: String? = null,
) : Exception(message) {

    /** One line for logcat: stage, message and any technical detail. */
    fun logLine(): String =
        "stage=${stage.tag} message=$message" + (detail?.let { " detail=$it" } ?: "")
}

enum class UpdateStage(val tag: String) {
    /** The URL, connection or redirect chain. */
    DOWNLOAD("download"),

    /** The HTTP status, content type, or the server closing early. */
    HTTP("http"),

    /** The number of bytes received does not match what was promised. */
    SIZE("size"),

    /** The file is not what the manifest says it should be. */
    HASH("hash"),

    /** Not a readable APK: not a ZIP, no manifest, truncated central directory. */
    APK_FORMAT("apk-format"),

    /** A real APK, but not this app, or not newer, or signed by someone else. */
    APK_IDENTITY("apk-identity"),

    /** Android refused the install (unknown sources, restricted settings, Play Protect). */
    PERMISSION("permission"),

    /** No installer activity could be launched, or the provider refused the URI. */
    INSTALLER("installer"),

    /** The file could not be written, renamed or deleted. */
    STORAGE("storage"),
}
