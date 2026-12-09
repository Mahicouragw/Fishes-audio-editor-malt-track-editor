package com.wishes.audioeditor.updates

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException

/**
 * Serves exactly one file — the downloaded update APK — to the package
 * installer, and nothing else to anybody.
 *
 * This is defensive hardening for the hand-off, not a proven fix for the
 * reported failure. What it buys over a generic `androidx.core.content.FileProvider`:
 *
 *  * one URI, decided in code, instead of a path prefix declared in XML — the
 *    only thing this provider can ever expose is `update.apk`;
 *  * `DISPLAY_NAME` and `SIZE` are answered from the very file that
 *    `openFile` will serve, so an installer that pre-checks the size cannot
 *    see a number that disagrees with the bytes;
 *  * `getType` returns null rather than throwing for a URI it does not own, so a
 *    resolver query from a third-party installer cannot fail mid-enumeration.
 *
 * (The exported-mixes provider still uses `FileProvider`, which is what it is
 * good at: several files, selected by path.)
 */
class UpdateFileProvider : ContentProvider() {

    override fun onCreate(): Boolean = true

    private fun apkFile(): File? = context?.let { UpdateManagerSite.apkFile(it) }

    /**
     * Derived from the package name rather than read back from `attachInfo`.
     * The manifest declares `${applicationId}.updates`, and this provider's
     * context is the app itself, so the two cannot disagree — and there is no
     * `attachInfo` override to get wrong.
     */
    private fun authority(): String? = context?.let { UpdateFileProvider.authority(it) }

    private fun isOurUri(uri: Uri): Boolean =
        uri.scheme == "content" &&
            uri.authority == authority() &&
            uri.lastPathSegment == UpdateManagerSite.APK_NAME

    /**
     * Opens the APK read-only. Only the real file is served, and only while it
     * exists: once the update is installed or dismissed the URI stops working,
     * so nothing can read a stale copy later.
     */
    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        if (!isOurUri(uri)) throw FileNotFoundException("unknown update uri")
        if (mode != "r") throw FileNotFoundException("the update file is read-only")
        val file = apkFile() ?: throw FileNotFoundException("no update file")
        if (!file.isFile || file.length() <= 0L) throw FileNotFoundException("the update file is gone")
        // MODE_READ_ONLY keeps the access check on the caller's own grant: the
        // installer holds a read grant for this URI and nothing broader.
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    /**
     * Answers the columns the installer asks for before it reads the package.
     *
     * A wrong size here is itself enough to make an installer reject a good
     * file, so the size comes from the file that will actually be opened.
     */
    override fun query(
        uri: Uri,
        projection: Array<out String>?,
        selection: String?,
        selectionArgs: Array<out String>?,
        sortOrder: String?,
    ): Cursor? {
        if (!isOurUri(uri)) return null
        val file = apkFile() ?: return null
        if (!file.isFile) return null
        val columns = projection?.filter {
            it == OpenableColumns.DISPLAY_NAME || it == OpenableColumns.SIZE
        }?.toTypedArray() ?: arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)
        val row = MatrixCursor(columns, 1)
        val values = columns.map { column ->
            when (column) {
                OpenableColumns.DISPLAY_NAME -> UpdateManagerSite.APK_NAME
                OpenableColumns.SIZE -> file.length()
                else -> null
            }
        }
        row.addRow(values.toTypedArray())
        return row
    }

    /**
     * Null, not an exception, for anything else: this is called by the
     * installer's own resolver, and a throw here would crash its query rather
     * than simply tell it the URI is not ours.
     */
    override fun getType(uri: Uri): String? =
        if (isOurUri(uri)) UpdateManagerSite.APK_MIME else null

    override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException("read-only")

    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0

    override fun update(
        uri: Uri,
        values: ContentValues?,
        selection: String?,
        selectionArgs: Array<out String>?,
    ): Int = 0

    companion object {
        fun authority(context: Context): String = "${context.packageName}.updates"

        /**
         * Builds the install Intent.
         *
         * The same URI goes in **both** `data` and `ClipData`: some OEM
         * installer builds read the grant from `data` and others from the clip,
         * and a grant that only one of them can see looks exactly like a missing
         * file — the generic parse error again. The flags are repeated on the
         * Intent as well, because `ClipData` does not carry them.
         */
        fun installIntent(context: Context, uri: Uri): Intent {
            val providerAuthority = authority(context)
            val spec = InstallRequest.spec(uri.toString())
            val problems = InstallRequest.problems(spec, providerAuthority)
            check(problems.isEmpty()) {
                // Refuse loudly rather than hand Android something that will
                // surface later as "problem parsing the package".
                "refusing to hand the installer a malformed request: $problems"
            }
            return InstallRequest.intent(spec, uri)
        }

        /** Whether any activity can actually handle the install Intent. */
        fun canInstall(context: Context, intent: Intent): Boolean =
            InstallRequest.canInstall(context, intent)
    }
}
