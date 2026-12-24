package org.number.aml.core

import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/**
 * Normative ETSI TS 103 625 Annex B body codec.
 * MIME type: application/x-www-form-urlencoded.
 */
object HttpsFormCodec {
    const val CONTENT_TYPE = "application/x-www-form-urlencoded"

    fun encode(payload: HttpsAmlPayload): String =
        payload.asOrderedMap().entries.joinToString("&") { (key, value) ->
            "${formEncode(key)}=${formEncode(value)}"
        }

    fun decode(body: String): HttpsAmlPayload {
        val fields = linkedMapOf<String, String>()
        if (body.isNotBlank()) {
            for (pair in body.split('&')) {
                if (pair.isEmpty()) continue
                val eq = pair.indexOf('=')
                val key = formDecode(if (eq >= 0) pair.substring(0, eq) else pair)
                val value = formDecode(if (eq >= 0) pair.substring(eq + 1) else "")
                fields[key] = value
            }
        }
        return HttpsPayloadParser.fromFields(fields)
    }

    private fun formEncode(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8).replace("+", "%20")

    private fun formDecode(value: String): String =
        URLDecoder.decode(value.replace("+", "%20"), StandardCharsets.UTF_8)
}
