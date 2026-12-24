package org.number.aml.core

object HttpsPayloadParser {
    private val known = setOf(
        "v",
        "location_latitude",
        "location_longitude",
        "location_accuracy",
        "location_time",
        "location_confidence",
        "location_source",
        "device_imsi",
        "device_imei",
        "cell_network_mcc",
        "cell_network_mnc",
        "location_altitude",
        "time",
        "emergency_number",
        "source",
        "device_number",
        "device_model",
        "device_iccid",
        "cell_home_mcc",
        "cell_home_mnc",
        "location_vertical_accuracy",
        "location_bearing",
        "location_speed",
        "Handset OS_version",
        "gt_location_latitude",
        "gt_location_longitude",
    )

    fun fromFields(fields: Map<String, String>): HttpsAmlPayload {
        fun required(name: String): String =
            fields[name]?.takeIf { it.isNotBlank() }
                ?: throw AmlFormatException("Missing mandatory HTTPS field '$name'")

        fun optionalDouble(name: String): Double? =
            fields[name]?.takeIf { it.isNotBlank() }?.toDoubleOrNull()
                ?: fields[name]?.takeIf { it.isNotBlank() }?.let {
                    throw AmlFormatException("HTTPS field '$name' must be numeric")
                }

        fun optionalLong(name: String): Long? =
            fields[name]?.takeIf { it.isNotBlank() }?.toLongOrNull()
                ?: fields[name]?.takeIf { it.isNotBlank() }?.let {
                    throw AmlFormatException("HTTPS field '$name' must be an integer timestamp")
                }

        val payload = HttpsAmlPayload(
            version = required("v").toIntOrNull()
                ?: throw AmlFormatException("v must be an integer"),
            locationLatitude = required("location_latitude").toDoubleOrNull()
                ?: throw AmlFormatException("location_latitude must be numeric"),
            locationLongitude = required("location_longitude").toDoubleOrNull()
                ?: throw AmlFormatException("location_longitude must be numeric"),
            locationAccuracy = required("location_accuracy").toDoubleOrNull()
                ?: throw AmlFormatException("location_accuracy must be numeric"),
            locationTime = required("location_time").toLongOrNull()
                ?: throw AmlFormatException("location_time must be unix milliseconds"),
            locationConfidence = required("location_confidence").toDoubleOrNull()
                ?: throw AmlFormatException("location_confidence must be numeric"),
            locationSource = required("location_source"),
            deviceImsi = required("device_imsi"),
            deviceImei = required("device_imei"),
            cellNetworkMcc = required("cell_network_mcc"),
            cellNetworkMnc = required("cell_network_mnc"),
            locationAltitude = optionalDouble("location_altitude"),
            time = optionalLong("time"),
            emergencyNumber = fields["emergency_number"],
            source = fields["source"],
            deviceNumber = fields["device_number"],
            deviceModel = fields["device_model"],
            cellHomeMcc = fields["cell_home_mcc"],
            cellHomeMnc = fields["cell_home_mnc"],
            locationVerticalAccuracy = optionalDouble("location_vertical_accuracy"),
            locationBearing = optionalDouble("location_bearing"),
            locationSpeed = optionalDouble("location_speed"),
            extras = fields.filterKeys { it !in known },
        )
        HttpsPayloadValidator.validate(payload)
        return payload
    }
}
