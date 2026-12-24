package org.number.aml

import android.content.Context
import android.location.LocationManager
import android.provider.Settings

/**
 * Temporarily enables location for the AML window and restores the user's prior
 * state afterwards. The previous enabled flag is kept in memory only.
 *
 * Public SDK builds toggle location through Settings.Secure. Platform builds may
 * also expose LocationManager.setLocationEnabledForUser; that hidden method is
 * invoked reflectively when present.
 */
class LocationStateGuard(private val context: Context) {
    private val locationManager = context.getSystemService(LocationManager::class.java)
    private var previousEnabled: Boolean? = null
    private var previousMode: Int? = null

    fun enableForEmergency() {
        if (previousEnabled != null) return
        previousEnabled = locationManager.isLocationEnabled
        previousMode = readLocationMode()
        if (previousEnabled == true) return
        if (!setLocationEnabledReflectively(true)) {
            Settings.Secure.putInt(
                context.contentResolver,
                Settings.Secure.LOCATION_MODE,
                Settings.Secure.LOCATION_MODE_HIGH_ACCURACY,
            )
        }
        PrivacySafeLog.info("Location enabled for AML window")
    }

    fun restore() {
        val previous = previousEnabled ?: return
        val mode = previousMode
        previousEnabled = null
        previousMode = null
        if (previous) return
        if (!setLocationEnabledReflectively(false)) {
            Settings.Secure.putInt(
                context.contentResolver,
                Settings.Secure.LOCATION_MODE,
                mode ?: Settings.Secure.LOCATION_MODE_OFF,
            )
        }
        PrivacySafeLog.info("Location state restored after AML window")
    }

    private fun readLocationMode(): Int =
        try {
            Settings.Secure.getInt(context.contentResolver, Settings.Secure.LOCATION_MODE)
        } catch (_: Settings.SettingNotFoundException) {
            if (locationManager.isLocationEnabled) {
                Settings.Secure.LOCATION_MODE_HIGH_ACCURACY
            } else {
                Settings.Secure.LOCATION_MODE_OFF
            }
        }

    private fun setLocationEnabledReflectively(enabled: Boolean): Boolean {
        return try {
            val method = LocationManager::class.java.methods.firstOrNull {
                it.name == "setLocationEnabledForUser" && it.parameterTypes.size == 2
            } ?: return false
            method.invoke(locationManager, enabled, android.os.Process.myUserHandle())
            true
        } catch (_: Exception) {
            false
        }
    }
}
