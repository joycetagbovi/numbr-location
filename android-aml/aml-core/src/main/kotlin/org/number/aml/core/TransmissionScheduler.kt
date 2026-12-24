package org.number.aml.core

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

enum class AmlSessionState {
    IDLE,
    RUNNING,
    CANCELLED,
    COMPLETED,
}

data class TransmissionPolicy(
    val sendOffsetsSeconds: List<Int> = listOf(0, 15, 30),
    val maxWindowSeconds: Int = 45,
) {
    init {
        require(sendOffsetsSeconds.isNotEmpty()) { "send offsets must not be empty" }
        require(sendOffsetsSeconds.all { it >= 0 }) { "send offsets must be >= 0" }
        require(maxWindowSeconds > 0) { "max window must be > 0" }
    }

    val offsetsWithinWindow: List<Int>
        get() = sendOffsetsSeconds.filter { it <= maxWindowSeconds }.distinct().sorted()
}

/**
 * Schedules AML transmissions at the configured offsets after call start.
 *
 * Default offsets are 0 s, 15 s and 30 s. The session ends at [TransmissionPolicy.maxWindowSeconds]
 * or immediately when [cancel] is called because the emergency call ended.
 */
class TransmissionScheduler(
    private val policy: TransmissionPolicy,
    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { runnable ->
        Thread(runnable, "aml-scheduler").apply { isDaemon = true }
    },
    private val ownsExecutor: Boolean = true,
    private val timeUnit: TimeUnit = TimeUnit.SECONDS,
) {
    private val futures = CopyOnWriteArrayList<ScheduledFuture<*>>()
    private val cancelled = AtomicBoolean(false)
    @Volatile
    var state: AmlSessionState = AmlSessionState.IDLE
        private set

    fun start(
        onSend: (attemptIndex: Int, offsetSeconds: Int) -> Unit,
        onFinished: (AmlSessionState) -> Unit,
    ) {
        check(state == AmlSessionState.IDLE) { "scheduler already started" }
        cancelled.set(false)
        state = AmlSessionState.RUNNING
        val offsets = policy.offsetsWithinWindow
        offsets.forEachIndexed { index, offset ->
            val future = executor.schedule(
                {
                    if (!cancelled.get() && state == AmlSessionState.RUNNING) {
                        onSend(index, offset)
                    }
                },
                offset.toLong(),
                timeUnit,
            )
            futures += future
        }
        val finish = executor.schedule(
            {
                if (cancelled.compareAndSet(false, false) && state == AmlSessionState.RUNNING) {
                    state = AmlSessionState.COMPLETED
                    onFinished(AmlSessionState.COMPLETED)
                    shutdownIfOwned()
                }
            },
            policy.maxWindowSeconds.toLong(),
            timeUnit,
        )
        futures += finish
    }

    fun cancel(onFinished: ((AmlSessionState) -> Unit)? = null) {
        if (!cancelled.compareAndSet(false, true)) return
        futures.forEach { it.cancel(false) }
        futures.clear()
        if (state == AmlSessionState.RUNNING || state == AmlSessionState.IDLE) {
            state = AmlSessionState.CANCELLED
            onFinished?.invoke(AmlSessionState.CANCELLED)
        }
        shutdownIfOwned()
    }

    private fun shutdownIfOwned() {
        if (ownsExecutor) {
            executor.shutdownNow()
        }
    }
}
