package com.wishes.audioeditor.updates

import java.io.File
import java.util.Properties

/**
 * The small "a hand-off is pending" record kept next to the downloaded APK.
 *
 * It exists because the download and the installer live in different processes
 * and the app's own memory is not guaranteed to survive the trip: a low-memory
 * tablet can kill the process while the installer is on screen. Without this,
 * the next launch cannot tell a pending update from a leftover file and either
 * deletes a file the installer still needs or keeps megabytes of junk forever.
 */
data class PendingInstall(
    val versionCode: Long,
    val versionName: String,
    /** Wall-clock time the APK was handed to the installer. */
    val handedOffAtMs: Long,
)

/**
 * Reads and writes [PendingInstall] as a properties file, with no Android
 * dependency so the rules around it can be tested on the JVM.
 *
 * A file that cannot be read is treated as "nothing pending": that is the safe
 * direction, because it can only lead to a retry, never to deleting a file an
 * installer still needs.
 */
object UpdateStateSite {

    const val FILE_NAME = "pending.properties"

    fun fileIn(dir: File): File = File(dir, FILE_NAME)

    fun write(dir: File, pending: PendingInstall): Boolean = runCatching {
        dir.mkdirs()
        val props = Properties().apply {
            setProperty("versionCode", pending.versionCode.toString())
            setProperty("versionName", pending.versionName)
            setProperty("handedOffAtMs", pending.handedOffAtMs.toString())
        }
        fileIn(dir).outputStream().use { props.store(it, "pending update hand-off") }
        true
    }.getOrDefault(false)

    fun read(dir: File): PendingInstall? = runCatching {
        val file = fileIn(dir)
        if (!file.isFile) return null
        val props = Properties()
        file.inputStream().use { props.load(it) }
        val code = props.getProperty("versionCode")?.toLongOrNull() ?: return null
        val at = props.getProperty("handedOffAtMs")?.toLongOrNull() ?: return null
        PendingInstall(
            versionCode = code,
            versionName = props.getProperty("versionName") ?: code.toString(),
            handedOffAtMs = at,
        )
    }.getOrNull()

    fun clear(dir: File) {
        runCatching { fileIn(dir).delete() }
    }
}
