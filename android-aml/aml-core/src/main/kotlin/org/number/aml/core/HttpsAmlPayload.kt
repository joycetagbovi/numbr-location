package org.number.aml.core

/**
 * ETSI TS 103 625 Annex B HTTPS fields.
 *
 * The normative on-wire body is `application/x-www-form-urlencoded`.
 * [HttpsJsonCodec] encodes the same keys as a JSON object for the Number
 * telecom API and the mock PSAP.
 */
data class HttpsAmlPayload(
    val version: Int,
    val locationLatitude: Double,
    val locationLongitude: Double,
    val locationAccuracy: Double,
    val locationTime: Long,
    val locationConfidence: Double,
    val locationSource: String,
    val deviceImsi: String,
    val deviceImei: String,
    val cellNetworkMcc: String,
    val cellNetworkMnc: String,
    val locationAltitude: Double? = null,
    val time: Long? = null,
    val emergencyNumber: String? = null,
    val source: String? = "CALL",
    val deviceNumber: String? = null,
    val deviceModel: String? = null,
    val cellHomeMcc: String? = null,
    val cellHomeMnc: String? = null,
    val locationVerticalAccuracy: Double? = null,
    val locationBearing: Double? = null,
    val locationSpeed: Double? = null,
    val extras: Map<String, String> = emptyMap(),
) {
    fun asOrderedMap(): LinkedHashMap<String, String> {
        val map = linkedMapOf<String, String>()
        map["v"] = version.toString()
        map["location_latitude"] = formatNumber(locationLatitude)
        map["location_longitude"] = formatNumber(locationLongitude)
        map["location_accuracy"] = formatNumber(locationAccuracy)
        map["location_time"] = locationTime.toString()
        map["location_confidence"] = formatNumber(locationConfidence)
        map["location_source"] = locationSource
        map["device_imsi"] = deviceImsi
        map["device_imei"] = deviceImei
        map["cell_network_mcc"] = cellNetworkMcc
        map["cell_network_mnc"] = cellNetworkMnc
        locationAltitude?.let { map["location_altitude"] = formatNumber(it) }
        time?.let { map["time"] = it.toString() }
        emergencyNumber?.let { map["emergency_number"] = it }
        source?.let { map["source"] = it }
        deviceNumber?.let { map["device_number"] = it }
        deviceModel?.let { map["device_model"] = it }
        cellHomeMcc?.let { map["cell_home_mcc"] = it }
        cellHomeMnc?.let { map["cell_home_mnc"] = it }
        locationVerticalAccuracy?.let { map["location_vertical_accuracy"] = formatNumber(it) }
        locationBearing?.let { map["location_bearing"] = formatNumber(it) }
        locationSpeed?.let { map["location_speed"] = formatNumber(it) }
        extras.forEach { (key, value) -> if (key !in map) map[key] = value }
        return map
    }

    companion object {
        fun from(
            location: AmlLocationFix,
            identity: AmlIdentity,
            emergencyNumber: String,
            callStartUtcMillis: Long,
            version: Int = 1,
            includeAltitude: Boolean = true,
        ): HttpsAmlPayload {
            val located = location.hasCoordinates
            return HttpsAmlPayload(
                version = version,
                locationLatitude = if (located) location.latitude!! else 0.0,
                locationLongitude = if (located) location.longitude!! else 0.0,
                locationAccuracy = if (located) location.accuracyMeters ?: 0.0 else 0.0,
                locationTime = location.timeUtcMillis,
                locationConfidence = if (located) location.confidence.coerceIn(0.0, 0.99) else 0.0,
                locationSource = (if (located) location.method else PositioningMethod.NONE).httpsSource,
                deviceImsi = PartialIdentifiers.httpsImsi(identity.imsi),
                deviceImei = PartialIdentifiers.httpsImei(identity.imei),
                cellNetworkMcc = identity.networkMcc,
                cellNetworkMnc = identity.networkMnc,
                locationAltitude = if (includeAltitude) {
                    if (located) location.altitudeMeters ?: 0.0 else 0.0
                } else {
                    null
                },
                time = callStartUtcMillis,
                emergencyNumber = emergencyNumber,
                source = "CALL",
                deviceNumber = identity.msisdn,
                deviceModel = identity.deviceModel,
                cellHomeMcc = identity.homeMcc,
                cellHomeMnc = identity.homeMnc,
                locationVerticalAccuracy = location.verticalAccuracyMeters,
                locationBearing = location.bearingDegrees,
                locationSpeed = location.speedMetersPerSecond,
            )
        }

        internal fun formatNumber(value: Double): String {
            val asLong = value.toLong()
            return if (value == asLong.toDouble() && value in -1.0e15..1.0e15 && value % 1.0 == 0.0) {
                asLong.toString()
            } else {
                CoordinateFormat.decimal(value, 7).trimEnd('0').trimEnd('.')
            }
        }
    }
}
