package org.number.aml.core

object HttpsPayloadValidator {
    fun validate(payload: HttpsAmlPayload) {
        if (payload.version < 1) throw AmlFormatException("v must be >= 1")
        if (payload.locationLatitude !in -90.0..90.0) {
            throw AmlFormatException("location_latitude outside ±90")
        }
        if (payload.locationLongitude !in -180.0..180.0) {
            throw AmlFormatException("location_longitude outside ±180")
        }
        if (payload.locationAccuracy < 0.0) {
            throw AmlFormatException("location_accuracy must be >= 0")
        }
        if (payload.locationTime <= 0L) {
            throw AmlFormatException("location_time must be unix milliseconds")
        }
        if (payload.locationConfidence < 0.0 || payload.locationConfidence > 1.0) {
            throw AmlFormatException("location_confidence must be a fraction in 0..1")
        }
        PositioningMethod.fromHttpsSource(payload.locationSource)
        if (!payload.deviceImsi.matches(Regex("^[0-9]{1,16}$"))) {
            throw AmlFormatException("device_imsi must be digits")
        }
        if (!payload.deviceImei.matches(Regex("^[0-9]{1,16}$"))) {
            throw AmlFormatException("device_imei must be digits")
        }
        if (!payload.cellNetworkMcc.matches(AmlIdentity.MCC)) {
            throw AmlFormatException("cell_network_mcc must be 3 digits")
        }
        if (!payload.cellNetworkMnc.matches(AmlIdentity.MNC)) {
            throw AmlFormatException("cell_network_mnc must be 2 or 3 digits")
        }
        payload.cellHomeMcc?.let {
            if (!it.matches(AmlIdentity.MCC)) throw AmlFormatException("cell_home_mcc must be 3 digits")
        }
        payload.cellHomeMnc?.let {
            if (!it.matches(AmlIdentity.MNC)) throw AmlFormatException("cell_home_mnc must be 2 or 3 digits")
        }
        payload.locationBearing?.let {
            if (it < 0.0 || it >= 360.0) throw AmlFormatException("location_bearing must be in [0, 360)")
        }
        payload.locationSpeed?.let {
            if (it < 0.0) throw AmlFormatException("location_speed must be >= 0")
        }
    }
}
