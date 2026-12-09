package com.wishes.audioeditor.updates

/**
 * What the device knows about the app and about the downloaded APK, in a form
 * that needs no Android to compare.
 */
data class ApkIdentity(
    /** Package name declared inside the downloaded APK. */
    val packageName: String,
    /** Version code declared inside the downloaded APK. */
    val versionCode: Long,
    /** SHA-256 of the signer certificate, uppercase hex with no separators. */
    val signerSha256: String,
)

/**
 * The rules that stop the installer from ever being handed the wrong file.
 *
 * Android's own "problem parsing the package" dialog is also what a user sees
 * when an APK belongs to a different app, is older than what is installed, or is
 * signed by a different key — all of which are decidable here, before the
 * installer exists, with a message that says which one it was.
 */
object UpdateIdentity {

    /** Normalises `AA:BB:..` / `aa bb ..` / `aabb..` to uppercase hex. */
    fun normaliseFingerprint(value: String): String =
        value.filter { it.isLetterOrDigit() }.uppercase()

    fun check(
        apk: ApkIdentity,
        installedPackage: String,
        installedVersionCode: Long,
        installedSignerSha256: String,
    ): UpdateFailure? {
        if (apk.packageName != installedPackage) {
            return UpdateFailure(
                UpdateStage.APK_IDENTITY,
                "That file is a different app (${apk.packageName}), so it was not installed.",
                "apk=${apk.packageName} installed=$installedPackage",
            )
        }
        val apkSigner = normaliseFingerprint(apk.signerSha256)
        val installedSigner = normaliseFingerprint(installedSignerSha256)
        if (installedSigner.isNotEmpty() && apkSigner != installedSigner) {
            return UpdateFailure(
                UpdateStage.APK_IDENTITY,
                "That app file is signed with a different key than the installed app, so Android would refuse it. Download the update from the official releases page.",
                "apk=$apkSigner installed=$installedSigner",
            )
        }
        if (apk.versionCode <= installedVersionCode) {
            return UpdateFailure(
                UpdateStage.APK_IDENTITY,
                "That app file is not newer than the one installed (${apk.versionCode} against $installedVersionCode), so there is nothing to install.",
                "apk=${apk.versionCode} installed=$installedVersionCode",
            )
        }
        return null
    }
}

/**
 * When the downloaded APK may be deleted.
 *
 * The old code deleted it 15 seconds after handing it to the installer, whether
 * or not the installer had finished reading it — and OEM installers can take
 * much longer than that to start. A file that disappears mid-read is another
 * way to produce a parse failure. These are the only safe moments:
 *
 *  * the installed version has caught up (the update really did happen);
 *  * the user dismissed the panel after the installer returned, which is the
 *    explicit "I am done with this" signal;
 *  * the user cancelled the download, so there is no pending install at all;
 *  * a frozen file is older than [staleAfterMs] — a week-old hand-off with no
 *    install is a leftover, not a pending update.
 */
object UpdateCleanup {

    /** A hand-off that produced no install in this long is abandoned. */
    const val STALE_AFTER_MS = 7L * 24 * 60 * 60 * 1000

    enum class Reason { INSTALLED_CAUGHT_UP, USER_DISMISSED, USER_CANCELLED, STALE }

    fun shouldDelete(
        reason: Reason,
        pendingSinceMs: Long?,
        nowMs: Long,
        installedVersionCode: Long,
        offeredVersionCode: Long,
    ): Boolean = when (reason) {
        Reason.INSTALLED_CAUGHT_UP -> installedVersionCode >= offeredVersionCode
        Reason.USER_DISMISSED -> true
        Reason.USER_CANCELLED -> true
        // The clock can move backwards; only a positive gap counts as old.
        Reason.STALE -> pendingSinceMs != null && nowMs - pendingSinceMs >= STALE_AFTER_MS
    }

    /**
     * Whether a file found at launch may be removed automatically.
     *
     * Only an *aged record* authorises a delete. No record at all is not
     * evidence of staleness — the record is written before the hand-off, so its
     * absence means the file is unexplained, and deleting it on a guess is
     * exactly what made a cancelled install impossible to retry. The caller
     * keeps it, and the next update overwrites it.
     */
    fun canDeleteAtLaunch(pendingSinceMs: Long?, nowMs: Long): Boolean =
        pendingSinceMs != null && shouldDelete(
            Reason.STALE,
            pendingSinceMs,
            nowMs,
            installedVersionCode = 0,
            offeredVersionCode = 0,
        )
}
