package org.number.aml.core

/**
 * Parses ETSI TS 103 625 SMS payloads.
 *
 * Servers shall accept attributes in any order and ignore unknown attributes
 * (clause 6.3.1 and clause 8.1).
 */
object SmsPayloadParser {
    fun parse(raw: String): SmsAmlMessage {
        val text = raw.trim()
        if (text.isEmpty()) throw AmlFormatException("Empty AML SMS")
        val pairs = text.split(';').filter { it.isNotEmpty() }
        if (pairs.isEmpty()) throw AmlFormatException("AML SMS has no attributes")

        val attributes = linkedMapOf<String, String>()
        for (pair in pairs) {
            val eq = pair.indexOf('=')
            if (eq <= 0) throw AmlFormatException("Malformed AML attribute '$pair'")
            val key = pair.substring(0, eq)
            val value = pair.substring(eq + 1)
            attributes[key] = value
        }

        val headerName = when {
            attributes.containsKey(SmsPayloadEncoder.NORMATIVE_HEADER) -> SmsPayloadEncoder.NORMATIVE_HEADER
            attributes.containsKey(SmsPayloadEncoder.ALIAS_HEADER) -> SmsPayloadEncoder.ALIAS_HEADER
            else -> throw AmlFormatException("AML SMS must start with A\"ML or AML header")
        }
        val version = attributes.getValue(headerName).toIntOrNull()
            ?: throw AmlFormatException("AML version must be numeric")

        fun required(name: String): String =
            attributes[name] ?: throw AmlFormatException("Missing mandatory SMS field '$name'")

        val known = setOf(
            SmsPayloadEncoder.NORMATIVE_HEADER,
            SmsPayloadEncoder.ALIAS_HEADER,
            "lt", "lg", "rd", "top", "lc", "pm", "si", "ei", "mcc", "mnc", "ml", "al", "toc",
        )
        val extras = attributes.filterKeys { it !in known }

        val mlRaw = required("ml")
        val ml = mlRaw.toIntOrNull() ?: throw AmlFormatException("ml must be numeric")

        val message = SmsAmlMessage(
            version = version,
            latitude = required("lt"),
            longitude = required("lg"),
            radius = required("rd"),
            timeOfPositioning = required("top"),
            confidence = required("lc"),
            positioningMethod = required("pm").singleOrNull()
                ?: throw AmlFormatException("pm must be a single character"),
            imsi = required("si"),
            imei = required("ei"),
            mcc = required("mcc"),
            mnc = required("mnc"),
            messageLength = ml,
            altitude = attributes["al"],
            timeOfCommunication = attributes["toc"],
            extras = extras,
            headerName = headerName,
        )
        SmsPayloadValidator.validate(message, text)
        return message
    }
}
