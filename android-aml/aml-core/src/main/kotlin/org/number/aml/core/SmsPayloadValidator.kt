package org.number.aml.core

object SmsPayloadValidator {
    fun validate(message: SmsAmlMessage, raw: String? = null) {
        if (message.version < 1) throw AmlFormatException("AML version must be >= 1")
        CoordinateFormat.parseLatitude(message.latitude)
        CoordinateFormat.parseLongitude(message.longitude)
        if (message.latitude.length > 9) throw AmlFormatException("lt exceeds 9 characters")
        if (message.longitude.length > 10) throw AmlFormatException("lg exceeds 10 characters")

        if (message.radius != "N") {
            if (!message.radius.matches(Regex("^[0-9]+(\\.[0-9]+)?$"))) {
                throw AmlFormatException("rd must be numeric metres or N")
            }
            if (message.radius.length > 5) throw AmlFormatException("rd exceeds 5 characters")
        }

        CoordinateFormat.parseTimeOfPositioning(message.timeOfPositioning)
        message.timeOfCommunication?.let { CoordinateFormat.parseTimeOfPositioning(it) }

        if (!message.confidence.matches(Regex("^[0-9]{1,2}$"))) {
            throw AmlFormatException("lc must be a 1-2 digit percentage")
        }
        val confidence = message.confidence.toInt()
        if (confidence !in 0..99) throw AmlFormatException("lc must be in 0..99")

        PositioningMethod.fromSmsCode(message.positioningMethod)

        if (!message.imsi.matches(Regex("^[0-9]{1,15}$"))) {
            throw AmlFormatException("si must be 1-15 digits")
        }
        if (!message.imei.matches(Regex("^[0-9]{1,16}$"))) {
            throw AmlFormatException("ei must be 1-16 digits")
        }
        if (!message.mcc.matches(AmlIdentity.MCC)) throw AmlFormatException("mcc must be 3 digits")
        if (!message.mnc.matches(AmlIdentity.MNC)) throw AmlFormatException("mnc must be 2 or 3 digits")

        if (message.positioningMethod == 'N' || message.radius == "N") {
            if (message.positioningMethod != 'N') {
                throw AmlFormatException("Null location must set pm=N")
            }
        }

        if (raw != null) {
            if (message.messageLength != raw.length) {
                throw AmlFormatException(
                    "ml=${message.messageLength} does not equal SMS length ${raw.length}",
                )
            }
            if (!raw.contains(";ml=") && !raw.startsWith("ml=")) {
                throw AmlFormatException("ml attribute missing")
            }
        }
    }
}
