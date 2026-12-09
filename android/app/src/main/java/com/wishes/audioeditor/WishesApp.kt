package com.wishes.audioeditor

import android.app.Application
import com.wishes.audioeditor.updates.UpdateManager

/**
 * Application entry point.
 *
 * The only unavoidable slow thing that happens here is housekeeping for a
 * previous update download. It runs on a background thread so a cold start is
 * never delayed, and it is safe on every launch: the directory is private, tiny,
 * and only ever holds files this app wrote. A file whose install is still
 * pending is deliberately kept, so a cancelled install can be retried without
 * downloading it again.
 */
class WishesApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Registered before anything can download, so a process death mid-update
        // still leaves a trace to clean up next time.
        UpdateManager.initialise(this)
    }
}
