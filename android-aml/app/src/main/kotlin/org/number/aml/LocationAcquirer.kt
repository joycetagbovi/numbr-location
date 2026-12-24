package org.number.aml

import android.annotation.SuppressLint
import android.content.Context
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Bundle
import android.os.Looper
import org.number.aml.core.AmlLocationFix
import org.number.aml.core.PositioningMethod
import java.util.concurrent.atomic.AtomicReference

/**
 * Google-free location acquisition using AOSP LocationManager only.
 *
 * Preference order: GPS_PROVIDER, FUSED_PROVIDER (API 31+), NETWORK_PROVIDER.
 * The latest fix is held in memory and dropped by [stop].
 */
class LocationAcquirer(context: Context) {
    private val locationManager = context.getSystemService(LocationManager::class.java)
    private val latest = AtomicReference<AmlLocationFix?>(null)
    private val listener = object : LocationListener {
        override fun onLocationChanged(location: Location) {
            latest.set(location.toFix())
        }

        @Deprecated("Deprecated in Java")
        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) = Unit
        override fun onProviderEnabled(provider: String) = Unit
        override fun onProviderDisabled(provider: String) = Unit
    }

    @SuppressLint("MissingPermission")
    fun start() {
        val providers = buildList {
            add(LocationManager.GPS_PROVIDER)
            add(LocationManager.FUSED_PROVIDER)
            add(LocationManager.NETWORK_PROVIDER)
        }
        for (provider in providers) {
            try {
                if (locationManager.isProviderEnabled(provider) || provider == LocationManager.FUSED_PROVIDER) {
                    locationManager.requestLocationUpdates(
                        provider,
                        1_000L,
                        0f,
                        listener,
                        Looper.getMainLooper(),
                    )
                    locationManager.getLastKnownLocation(provider)?.let { last ->
                        val current = latest.get()
                        if (current == null || last.time >= current.timeUtcMillis) {
                            latest.set(last.toFix())
                        }
                    }
                }
            } catch (_: Exception) {
                PrivacySafeLog.warn("Location provider unavailable")
            }
        }
    }

    fun currentOrUnavailable(nowUtcMillis: Long): AmlLocationFix =
        latest.get() ?: AmlLocationFix.unavailable(nowUtcMillis)

    fun stop() {
        try {
            locationManager.removeUpdates(listener)
        } catch (_: Exception) {
            // Provider already gone.
        }
        latest.set(null)
    }

    private fun Location.toFix(): AmlLocationFix {
        val method = when (provider) {
            LocationManager.GPS_PROVIDER -> PositioningMethod.GNSS
            LocationManager.NETWORK_PROVIDER -> PositioningMethod.CELL
            LocationManager.FUSED_PROVIDER -> PositioningMethod.GNSS
            else -> PositioningMethod.fromProvider(provider)
        }
        return AmlLocationFix(
            latitude = latitude,
            longitude = longitude,
            accuracyMeters = if (hasAccuracy()) accuracy.toDouble() else null,
            altitudeMeters = if (hasAltitude()) altitude else null,
            verticalAccuracyMeters = if (hasVerticalAccuracy()) verticalAccuracyMeters.toDouble() else null,
            confidence = 0.68,
            method = method,
            timeUtcMillis = time,
            bearingDegrees = if (hasBearing()) bearing.toDouble() else null,
            speedMetersPerSecond = if (hasSpeed()) speed.toDouble() else null,
        )
    }
}
