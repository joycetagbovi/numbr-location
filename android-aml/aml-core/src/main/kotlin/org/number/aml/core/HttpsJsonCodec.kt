package org.number.aml.core

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/**
 * JSON encoding of the ETSI TS 103 625 Annex B field set.
 *
 * National PSAPs that follow Annex B expect form bodies. This JSON object uses
 * the same keys so the Number Web backend and the mock PSAP can validate one
 * field dictionary. Country profiles select `form` or `json`.
 */
object HttpsJsonCodec {
    const val CONTENT_TYPE = "application/json"

    private val json = Json { ignoreUnknownKeys = true; isLenient = false }

    fun encode(payload: HttpsAmlPayload): String {
        val numeric = setOf(
            "v",
            "location_latitude",
            "location_longitude",
            "location_accuracy",
            "location_time",
            "location_confidence",
            "location_altitude",
            "time",
            "location_vertical_accuracy",
            "location_bearing",
            "location_speed",
        )
        val obj = buildJsonObject {
            payload.asOrderedMap().forEach { (key, value) ->
                if (key in numeric) {
                    val asLong = value.toLongOrNull()
                    val asDouble = value.toDoubleOrNull()
                    when {
                        asLong != null && !value.contains('.') -> put(key, asLong)
                        asDouble != null -> put(key, asDouble)
                        else -> put(key, value)
                    }
                } else {
                    put(key, value)
                }
            }
        }
        return obj.toString()
    }

    fun decode(body: String): HttpsAmlPayload {
        val element = json.parseToJsonElement(body)
        if (element !is JsonObject) throw AmlFormatException("HTTPS JSON body must be an object")
        val fields = linkedMapOf<String, String>()
        for ((key, value) in element) {
            fields[key] = stringify(value)
        }
        return HttpsPayloadParser.fromFields(fields)
    }

    private fun stringify(value: JsonElement): String = when (value) {
        is JsonNull -> ""
        is JsonPrimitive -> value.content
        else -> value.toString()
    }

    fun readNumber(obj: JsonObject, key: String): Double? =
        obj[key]?.jsonPrimitive?.doubleOrNull

    fun readLong(obj: JsonObject, key: String): Long? =
        obj[key]?.jsonPrimitive?.longOrNull
}
