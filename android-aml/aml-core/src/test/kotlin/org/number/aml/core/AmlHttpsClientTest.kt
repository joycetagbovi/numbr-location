package org.number.aml.core

import com.sun.net.httpserver.HttpServer
import java.net.InetSocketAddress
import java.net.URI
import java.time.Duration
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class AmlHttpsClientTest {
    @Test
    fun postsJsonToLoopbackAndRetriesServerErrors() {
        val hits = AtomicInteger()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/aml") { exchange ->
            val count = hits.incrementAndGet()
            val body = exchange.requestBody.readBytes().toString(Charsets.UTF_8)
            val status = if (count == 1) 500 else 200
            if (count > 1) {
                HttpsJsonCodec.decode(body)
            }
            exchange.sendResponseHeaders(status, -1)
            exchange.close()
        }
        server.start()
        try {
            val port = server.address.port
            val client = AmlHttpsClient(
                HttpsClientConfig(
                    endpoint = URI.create("http://127.0.0.1:$port/aml"),
                    timeout = Duration.ofSeconds(2),
                    maxRetries = 2,
                    bodyFormat = HttpsBodyFormat.JSON,
                    allowCleartextLoopback = true,
                ),
                sleeper = {},
            )
            val payload = HttpsAmlPayload.from(
                location = AmlLocationFix(
                    latitude = -26.204103,
                    longitude = 28.047305,
                    accuracyMeters = 12.0,
                    confidence = 0.68,
                    method = PositioningMethod.GNSS,
                    timeUtcMillis = 1_798_000_000_000,
                ),
                identity = AmlIdentity(
                    imsi = "655011234567890",
                    imei = "356708041746734",
                    homeMcc = "655",
                    homeMnc = "01",
                    networkMcc = "655",
                    networkMnc = "01",
                ),
                emergencyNumber = "112",
                callStartUtcMillis = 1_798_000_000_000,
            )
            val result = client.post(payload)
            assertTrue(result.success)
            assertEquals(200, result.statusCode)
            assertEquals(2, result.attempts)
        } finally {
            server.stop(0)
        }
    }

    @Test
    fun refusesCleartextNonLoopback() {
        assertFailsWith<AmlFormatException> {
            AmlHttpsClient(
                HttpsClientConfig(
                    endpoint = URI.create("http://example.invalid/aml"),
                    allowCleartextLoopback = true,
                ),
            )
        }
    }
}
