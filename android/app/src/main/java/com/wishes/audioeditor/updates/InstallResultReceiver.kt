package com.wishes.audioeditor.updates

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock

/**
 * Notices when the user comes back from the "install unknown apps" screen.
 *
 * Android does not tell an app that it was returned to from Settings, and
 * relying on `onResume` alone misses the case where the process was killed while
 * the user was away (common on a low-memory phone). An alarm fires shortly after
 * the settings screen is opened; when it does, the grant is checked and the
 * update continues if it was given.
 */
class InstallResultReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent) {
        onReturnFromSettings?.invoke(context.applicationContext)
    }

    companion object {
        private const val ACTION = "com.wishes.audioeditor.INSTALL_RESULT"
        private const val REQUEST_CODE = 4711

        var onReturnFromSettings: ((Context) -> Unit)? = null

        /** Schedules the follow-up check that runs when the user leaves Settings. */
        fun arm(context: Context) {
            val manager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val pending = pendingIntent(context) ?: return
            // One minute is long enough to grant a permission and short enough
            // that the check still runs if the process is killed afterwards.
            val at = SystemClock.elapsedRealtime() + 60_000
            runCatching {
                if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.M) {
                    manager.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME, at, pending)
                } else {
                    manager.set(AlarmManager.ELAPSED_REALTIME, at, pending)
                }
            }
        }

        fun arm(context: Context, delayMs: Long) {
            val manager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val pending = pendingIntent(context) ?: return
            runCatching {
                manager.set(
                    AlarmManager.ELAPSED_REALTIME,
                    SystemClock.elapsedRealtime() + delayMs,
                    pending,
                )
            }
        }

        private fun pendingIntent(context: Context): PendingIntent? = runCatching {
            val intent = Intent(context, InstallResultReceiver::class.java).setAction(ACTION)
            PendingIntent.getBroadcast(
                context,
                REQUEST_CODE,
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }.getOrNull()
    }
}

/**
 * Runs `onGranted` if the install permission is now present, otherwise
 * `onStillMissing`. Kept out of the receiver so it can be unit-tested.
 */
fun resumed(context: Context, onGranted: () -> Unit, onStillMissing: () -> Unit) {
    if (UpdateManager.canInstallPackages(context)) onGranted() else onStillMissing()
}
