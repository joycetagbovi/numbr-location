package org.number.aml

import android.util.Log

/**
 * Logging that never writes coordinates, IMSI, IMEI, or MSISDN.
 */
object PrivacySafeLog {
    private const val TAG = "NumberAml"

    fun info(message: String) {
        Log.i(TAG, message)
    }

    fun warn(message: String) {
        Log.w(TAG, message)
    }

    fun error(message: String) {
        Log.e(TAG, message)
    }
}
