package org.number.aml.core

import java.net.HttpURLConnection
import java.net.URI
import java.time.Duration

data class HttpsClientConfig(
    val endpoint: URI,
    val timeout: Duration = Duration.ofSeconds(8),
    val maxRetries: Int = 2,
    val bodyFormat: HttpsBodyFormat = HttpsBodyFormat.FORM,
    val allowCleartextLoopback: Boolean = false,
    val extraHeaders: Map<String, String> = emptyMap(),
)

enum class HttpsBodyFormat { FORM, JSON }

data class HttpsSendResult(
    val statusCode: Int,
    val attempts: Int,
    val success: Boolean,
)

/**
 * TLS HTTP client for AML HTTPS POSTs.
 *
 * Uses HttpURLConnection so the same client runs on the JVM test runtime and on
 * Android, which does not ship java.net.http.HttpClient.
 *
 * Production endpoints must use HTTPS. Cleartext HTTP is accepted only for
 * loopback addresses when [HttpsClientConfig.allowCleartextLoopback] is true,
 * which is how the local mock PSAP is reached in tests.
 *
 * Location payloads are not logged.
 */
class AmlHttpsClient(
    private val config: HttpsClientConfig,
    private val sleeper: (Long) -> Unit = { Thread.sleep(it) },
) {
    init {
        val scheme = config.endpoint.scheme?.lowercase()
        val host = config.endpoint.host?.lowercase()
        val loopback = host == "127.0.0.1" || host == "localhost" || host == "::1"
        when (scheme) {
            "https" -> Unit
            "http" -> {
                if (!config.allowCleartextLoopback || !loopback) {
                    throw AmlFormatException("AML HTTPS client refuses cleartext endpoint ${config.endpoint}")
                }
            }
            else -> throw AmlFormatException("Unsupported AML endpoint scheme '$scheme'")
        }
        require(config.maxRetries >= 0) { "maxRetries must be >= 0" }
    }

    fun post(payload: HttpsAmlPayload): HttpsSendResult {
        val body: String
        val contentType: String
        when (config.bodyFormat) {
            HttpsBodyFormat.FORM -> {
                body = HttpsFormCodec.encode(payload)
                contentType = HttpsFormCodec.CONTENT_TYPE
            }
            HttpsBodyFormat.JSON -> {
                body = HttpsJsonCodec.encode(payload)
                contentType = HttpsJsonCodec.CONTENT_TYPE
            }
        }
        return postRaw(body, contentType)
    }

    fun postRaw(body: String, contentType: String): HttpsSendResult {
        var attempt = 0
        var lastStatus = 0
        val maxAttempts = config.maxRetries + 1
        val timeoutMs = config.timeout.toMillis().toInt().coerceAtLeast(1)
        while (attempt < maxAttempts) {
            attempt += 1
            var connection: HttpURLConnection? = null
            try {
                connection = (config.endpoint.toURL().openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = timeoutMs
                    readTimeout = timeoutMs
                    doOutput = true
                    instanceFollowRedirects = true
                    setRequestProperty("Content-Type", contentType)
                    setRequestProperty("Accept", "application/json, text/plain, */*")
                    config.extraHeaders.forEach { (name, value) -> setRequestProperty(name, value) }
                }
                connection.outputStream.use { stream ->
                    stream.write(body.toByteArray(Charsets.UTF_8))
                }
                lastStatus = connection.responseCode
                if (lastStatus in 200..299) {
                    return HttpsSendResult(lastStatus, attempt, success = true)
                }
                if (lastStatus in 400..499 && lastStatus != 408 && lastStatus != 429) {
                    return HttpsSendResult(lastStatus, attempt, success = false)
                }
            } catch (_: Exception) {
                lastStatus = 0
            } finally {
                connection?.disconnect()
            }
            if (attempt < maxAttempts) {
                sleeper(backoffMillis(attempt))
            }
        }
        return HttpsSendResult(lastStatus, attempt, success = false)
    }

    private fun backoffMillis(attempt: Int): Long = (200L * attempt).coerceAtMost(2_000L)
}
