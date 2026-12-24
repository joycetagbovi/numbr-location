package org.number.aml.core

/**
 * In-memory location fix used to build an AML message.
 *
 * Instances must not be written to disk or logs. Call [clear] when the AML
 * window ends so coordinates are dropped from the session.
 */
data class AmlLocationFix(
    val latitude: Double?,
    val longitude: Double?,
    val accuracyMeters: Double?,
    val altitudeMeters: Double? = null,
    val verticalAccuracyMeters: Double? = null,
    val confidence: Double = 0.68,
    val method: PositioningMethod = PositioningMethod.NONE,
    val timeUtcMillis: Long,
    val bearingDegrees: Double? = null,
    val speedMetersPerSecond: Double? = null,
) {
    val hasCoordinates: Boolean
        get() = latitude != null && longitude != null && method != PositioningMethod.NONE

    fun cleared(): AmlLocationFix = AmlLocationFix(
        latitude = null,
        longitude = null,
        accuracyMeters = null,
        altitudeMeters = null,
        verticalAccuracyMeters = null,
        confidence = 0.0,
        method = PositioningMethod.NONE,
        timeUtcMillis = timeUtcMillis,
    )

    companion object {
        fun unavailable(timeUtcMillis: Long): AmlLocationFix = AmlLocationFix(
            latitude = null,
            longitude = null,
            accuracyMeters = null,
            confidence = 0.0,
            method = PositioningMethod.NONE,
            timeUtcMillis = timeUtcMillis,
        )
    }
}
