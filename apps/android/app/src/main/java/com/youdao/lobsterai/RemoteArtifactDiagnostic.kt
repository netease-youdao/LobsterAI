package com.youdao.lobsterai

/** Immutable, bounded protocol fields only; never accepts file names, paths or error text. */
internal class RemoteArtifactDiagnostic private constructor(internal val fields: String) {
    companion object {
        fun field(value: String?): String = when {
            value.isNullOrEmpty() -> "none"
            value.length > 64 || value.any { it !in 'a'..'z' && it !in 'A'..'Z' && it !in '0'..'9' && it != '-' && it != '_' } -> "invalid"
            else -> value
        }

        private fun id(value: String?): String {
            val safe = field(value)
            return if (safe == "none" || safe == "invalid") safe else safe.takeLast(8)
        }

        fun block(sessionId: String?, messageId: String, block: RemoteContentBlock, downloadSupported: Boolean) =
            RemoteArtifactDiagnostic("event=artifact_block session=${id(sessionId)} msg_ref=${id(messageId)} " +
                "artifact=${id(block.artifactId)} availability=${field(block.availability)} reason=${field(block.reason)} " +
                "has_version=${block.artifactVersion != null} reference_mode=${field(block.referenceMode)} " +
                "download_supported=$downloadSupported")

        fun open(sessionId: String, artifactId: String?, availability: String?, reason: String?,
                 suspended: Boolean, sessionMatches: Boolean, downloadSupported: Boolean) =
            RemoteArtifactDiagnostic("event=artifact_open session=${id(sessionId)} artifact=${id(artifactId)} " +
                "availability=${field(availability)} reason=${field(reason)} suspended=$suspended " +
                "session_matches=$sessionMatches download_supported=$downloadSupported")

        fun manifest(artifact: RemoteArtifact): RemoteArtifactDiagnostic {
            val selected = artifact.selectedVersion ?: artifact.latest
            return RemoteArtifactDiagnostic("event=artifact_manifest session=${id(artifact.sessionId)} artifact=${id(artifact.id)} " +
                "availability=${field(artifact.availability)} sync_state=${field(artifact.syncState)} reason=${field(artifact.reason)} " +
                "has_latest=${artifact.latest != null} has_pending=${artifact.pendingVersion != null} " +
                "size_valid=${selected?.validatedSize != null} digest_valid=${selected?.hasValidDigest == true}")
        }

        fun preview(source: String, supported: Boolean, extension: String) =
            RemoteArtifactDiagnostic("event=artifact_preview source=${field(source)} supported=$supported extension=${field(extension)}")
    }
}
