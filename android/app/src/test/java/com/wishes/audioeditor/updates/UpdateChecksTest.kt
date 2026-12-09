package com.wishes.audioeditor.updates

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The checks applied to the *start* of a response body.
 *
 * A CDN that has lost the asset answers with a status page and HTTP 200, so the
 * status code cannot distinguish "the APK" from "an apology". The ZIP magic can.
 */
class UpdateChecksTest {

    @Test
    fun `an html page is rejected as not-an-apk`() {
        val failure = UpdateChecks.bodyProblem("<!doctype html><html>".toByteArray())
        assertNotNull(failure)
        assertEquals(UpdateStage.HTTP, failure!!.stage)
    }

    @Test
    fun `a json error is rejected as not-an-apk`() {
        assertNotNull(UpdateChecks.bodyProblem("{\"message\":\"Not Found\"}".toByteArray()))
    }

    @Test
    fun `a gzip magic is not mistaken for a zip`() {
        // 0x1f 0x8b would also arrive if a proxy re-compressed the body, and it
        // is not an APK either.
        assertNotNull(UpdateChecks.bodyProblem(byteArrayOf(0x1f, 0x8b.toByte(), 0x08)))
    }

    @Test
    fun `a zip header passes`() {
        assertNull(UpdateChecks.bodyProblem("PK\u0003\u0004".toByteArray()))
        assertNull(UpdateChecks.bodyProblem("PK\u0005\u0006".toByteArray()))
    }

    @Test
    fun `an empty read is left to the byte count check`() {
        // An empty body is a size failure with a better message, not a format one.
        assertNull(UpdateChecks.bodyProblem(ByteArray(0)))
    }

    @Test
    fun `a single byte cannot be judged`() {
        assertNotNull(UpdateChecks.bodyProblem(byteArrayOf(0x50)))
    }
}
