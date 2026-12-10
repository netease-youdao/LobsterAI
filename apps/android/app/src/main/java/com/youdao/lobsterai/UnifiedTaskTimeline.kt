package com.youdao.lobsterai

import java.time.Duration
import java.time.Instant

internal enum class TaskSource(val label: String) { ALL("全部"), CLOUD("云端"), DESKTOP("电脑") }

internal data class SourcedTask(val session: RemoteSessionSummary, val cloud: Boolean) {
    val key = (if (cloud) "cloud/" else "desktop/") + session.id
    val date = RemoteSessionReadState.instant(session.updatedAt)
}

internal fun mergeTaskSources(cloud: List<RemoteSessionSummary>, desktop: List<RemoteSessionSummary>): List<SourcedTask> =
    (cloud.map { SourcedTask(it, true) } + desktop.map { SourcedTask(it, false) })
        .distinctBy { it.key }
        .sortedWith(compareByDescending<SourcedTask> { it.date }.thenByDescending { it.session.id }.thenBy { it.cloud })

/** Defer older rows from the other source until its position in the merged timeline is known. */
internal fun chronologicalDrawerRows(merged: List<SourcedTask>, unfinishedCloudTail: Instant?,
    unfinishedDesktopTail: Instant?): List<SourcedTask> = merged.filter { row ->
    val otherTail = if (row.cloud) unfinishedDesktopTail else unfinishedCloudTail
    otherTail == null || (row.date?.let { it >= otherTail } ?: row.session.activeInDrawer)
}

internal fun nextTaskPages(cloudMore: Boolean, cloudTail: Instant?, desktopMore: Boolean, desktopTail: Instant?): Pair<Boolean, Boolean> {
    if (!cloudMore || !desktopMore || cloudTail == null || desktopTail == null ||
        Duration.between(cloudTail, desktopTail).abs() <= Duration.ofDays(1)) return cloudMore to desktopMore
    return cloudTail.isAfter(desktopTail) to desktopTail.isAfter(cloudTail)
}
