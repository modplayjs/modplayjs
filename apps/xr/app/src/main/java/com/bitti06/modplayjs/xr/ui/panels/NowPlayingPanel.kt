package com.bitti06.modplayjs.xr.ui.panels

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.bitti06.modplayjs.xr.R
import com.bitti06.modplayjs.xr.state.XrStore
import com.bitti06.modplayjs.xr.ui.panel.DetailsButton
import com.bitti06.modplayjs.xr.ui.panel.LibraryButton
import com.bitti06.modplayjs.xr.ui.panel.MetaText
import com.bitti06.modplayjs.xr.ui.panel.PanelScaffold
import com.bitti06.modplayjs.xr.ui.panel.PanelTokens
import com.bitti06.modplayjs.xr.ui.panel.SettingsButton

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun NowPlayingPanel() {
    val state by XrStore.state.collectAsState()
    val libraryVersion by XrStore.libraryVersion.collectAsState()
    val playback = state.player
    var volume by remember { mutableFloatStateOf(playback.volume.toFloat()) }
    LaunchedEffect(playback.volume) { volume = playback.volume.toFloat() }
    val currentTrack = state.queue.tracks.getOrNull(state.queue.index)

    PanelScaffold(
        title = stringResource(R.string.xr_now_playing),
        subtitle = if (playback.loaded) playback.format else null,
        headerActions = {
            if (currentTrack != null) {
                val favorites = remember(libraryVersion) { XrStore.favorites() }
                val isFav = currentTrack.uriString in favorites
                Text(
                    if (isFav) "★" else "☆",
                    fontSize = PanelTokens.ChipText,
                    color = if (isFav) PanelTokens.Accent else PanelTokens.TextDim,
                    modifier = Modifier
                        .padding(start = PanelTokens.GapSm)
                        .clip(RoundedCornerShape(50))
                        .background(PanelTokens.SurfaceSunken)
                        .clickable { XrStore.toggleFavorite(currentTrack.uri) }
                        .padding(horizontal = 10.dp, vertical = 5.dp),
                )
            }
            LibraryButton()
            DetailsButton()
            SettingsButton()
        },
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(PanelTokens.GapXs)) {
            Tag(
                if (playback.spatialEnabled) "SPATIAL · ${playback.channels}" else "STEREO",
                accent = playback.spatialEnabled,
            )
            if (playback.layout.isNotBlank() && playback.spatialEnabled) {
                Tag(playback.layout)
            }
            Spacer(Modifier.weight(1f))
            MetaText(
                if (playback.loaded) {
                    stringResource(
                        R.string.xr_now_meta,
                        playback.channels,
                        formatTime(playback.positionMs),
                        formatTime(playback.durationMs),
                    )
                } else {
                    stringResource(R.string.xr_push_hint, "…/files/modules")
                },
                color = PanelTokens.TextFaint,
            )
        }

        Text(
            playback.title.ifBlank { stringResource(R.string.xr_no_track) },
            fontSize = PanelTokens.Title,
            fontWeight = FontWeight.SemiBold,
            color = PanelTokens.Text,
            maxLines = 1,
        )

        Visualizer(
            mode = state.settings.view.visualizer,
            channels = playback.channels,
            active = playback.playing,
        )

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PanelTokens.Gap),
        ) {
            CircleButton("■") { XrStore.stop() }
            CircleButton("⏮") { XrStore.seek(0L) }
            CircleButton("|◀") { XrStore.previous() }
            CircleButton(if (playback.playing) "❚❚" else "▶", primary = true) { XrStore.playPause() }
            CircleButton("▶|") { XrStore.next() }
            // 3-state Loop / Repeat button
            val repeatMode = state.settings.playback.repeat
            val repeatLabel = when (repeatMode) {
                "all" -> "🔁"
                "one" -> "🔂"
                else -> "↳"
            }
            CircleButton(repeatLabel) {
                val nextMode = when (repeatMode) {
                    "off" -> "all"
                    "all" -> "one"
                    else -> "off"
                }
                XrStore.updateSettings { s -> s.copy(playback = s.playback.copy(repeat = nextMode)) }
            }
            // Auto-advance toggle button
            val autoAdvance = state.settings.playback.autoAdvance
            CircleButton(if (autoAdvance) "⏭" else "⏯") {
                XrStore.updateSettings { s -> s.copy(playback = s.playback.copy(autoAdvance = !autoAdvance)) }
            }
            if (playback.seekable) {
                CircleButton("−10") { XrStore.seek(playback.positionMs - 10_000L) }
                CircleButton("+10") { XrStore.seek(playback.positionMs + 10_000L) }
            }
            Spacer(Modifier.weight(1f))
            MetaText(formatTime(playback.positionMs), color = PanelTokens.TextFaint)
        }

        // No invented length. A module that reports no duration has none, and
        // a slider scaled to a guessed 3 minutes lands the playhead in the wrong
        // place: at 1/3 of a 40 s tune it seeks to 60 s, i.e. past the end. The
        // engine says whether a seek is possible; when it is not, the slider is
        // disabled and the position is still shown.
        val knownDuration = playback.durationMs > 0
        var seekingProgress by remember { mutableFloatStateOf(-1f) }
        val currentProgress =
            if (seekingProgress >= 0f) {
                seekingProgress
            } else if (knownDuration) {
                (playback.positionMs.toFloat() / playback.durationMs).coerceIn(0f, 1f)
            } else {
                0f
            }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PanelTokens.GapSm),
            modifier = Modifier.fillMaxWidth(),
        ) {
            MetaText(formatTime(playback.positionMs), color = PanelTokens.TextDim)
            Slider(
                value = currentProgress,
                onValueChange = { seekingProgress = it },
                onValueChangeFinished = {
                    if (knownDuration && seekingProgress >= 0f) {
                        XrStore.seek((seekingProgress * playback.durationMs).toLong())
                    }
                    seekingProgress = -1f
                },
                valueRange = 0f..1f,
                enabled = playback.loaded && playback.seekable && knownDuration,
                colors = SliderDefaults.colors(
                    thumbColor = PanelTokens.AccentAlt,
                    activeTrackColor = PanelTokens.Accent,
                    inactiveTrackColor = PanelTokens.SurfaceSunken,
                ),
                modifier = Modifier.weight(1f).height(26.dp),
            )
            MetaText(if (knownDuration) formatTime(playback.durationMs) else "—", color = PanelTokens.TextDim)
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(PanelTokens.GapSm),
        ) {
            Text("🔊", fontSize = PanelTokens.Body, color = PanelTokens.TextDim)
            Slider(
                value = volume,
                onValueChange = { volume = it },
                onValueChangeFinished = { XrStore.setVolume(volume.toInt()) },
                valueRange = 0f..100f,
                colors =
                    SliderDefaults.colors(
                        thumbColor = PanelTokens.Accent,
                        activeTrackColor = PanelTokens.Accent,
                        inactiveTrackColor = PanelTokens.SurfaceSunken,
                    ),
                modifier = Modifier.weight(1f).height(26.dp),
            )
            Text(
                "${volume.toInt()}",
                fontSize = PanelTokens.Mono,
                fontFamily = FontFamily.Monospace,
                color = PanelTokens.TextDim,
                modifier = Modifier.width(26.dp),
            )
        }

        if (state.settings.view.showChannelStrip && playback.channels > 0) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(PanelTokens.GapSm),
                ) {
                    Text(
                        stringResource(R.string.xr_channels_label),
                        fontSize = PanelTokens.Meta,
                        fontWeight = FontWeight.Bold,
                        color = PanelTokens.TextDim,
                    )
                    LazyRow(
                        modifier = Modifier.weight(1f),
                        horizontalArrangement = Arrangement.spacedBy(4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        items(count = playback.channels, key = { it }) { i ->
                            val muted = playback.muted.contains(i)
                            val isSolo = playback.solo == i
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(
                                        when {
                                            isSolo -> PanelTokens.AccentAlt
                                            muted -> PanelTokens.SurfaceSunken
                                            else -> PanelTokens.SurfaceRaised
                                        },
                                    )
                                    .combinedClickable(
                                        onClick = { XrStore.toggleMute(i) },
                                        onLongClick = { XrStore.toggleSolo(i) },
                                    )
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    (i + 1).toString().padStart(2, '0'),
                                    fontSize = PanelTokens.Mono,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = if (isSolo || !muted) FontWeight.Bold else FontWeight.Normal,
                                    color = when {
                                        isSolo -> PanelTokens.OnAccent
                                        muted -> PanelTokens.TextFaint
                                        playback.spatialEnabled && i < playback.azimuths.size -> PanelTokens.Accent
                                        else -> PanelTokens.TextDim
                                    },
                                )
                            }
                        }
                    }
                }
                Text(
                    stringResource(R.string.xr_channels_hint),
                    fontSize = PanelTokens.Meta,
                    color = PanelTokens.TextFaint,
                )
            }
        }
    }
}

private val FALLBACK_BARS = intArrayOf(8, 16, 24, 12, 20, 7, 22, 11, 17, 6, 19, 13, 9, 15, 21, 10)

/**
 * Channel levels. The engine reports one level per channel, so "spectrum" and
 * "waveform" both draw the same data; a real FFT would be new engine output.
 */
@Composable
private fun Visualizer(
    mode: String,
    channels: Int,
    active: Boolean,
) {
    if (mode == "off") return
    val levels by XrStore.levels.collectAsState()
    val bars = maxOf(channels, 1).coerceAtMost(16)
    val barW = 5.dp
    val gap = PanelTokens.GapXs
    val totalW = barW * bars + gap * (bars - 1)
    androidx.compose.foundation.Canvas(
        modifier = Modifier
            .width(totalW)
            .height(28.dp),
    ) {
        val barWPx = barW.toPx()
        val gapPx = gap.toPx()
        val radiusPx = 2.dp.toPx()
        val corner = androidx.compose.ui.geometry.CornerRadius(radiusPx, radiusPx)
        for (i in 0 until bars) {
            val level = if (i < levels.size) levels[i].coerceIn(0f, 1f) else 0f
            val fallback = FALLBACK_BARS[i % 16]
            val barHeightDp =
                when {
                    mode == "waveform" -> if (active) fallback else fallback / 3
                    levels.isEmpty() -> if (active) fallback / 2 else fallback / 4
                    else -> 2 + (level * 26f).toInt()
                }
            val hPx = barHeightDp.dp.toPx()
            drawRoundRect(
                color = if (i % 3 == 0) PanelTokens.Accent else PanelTokens.AccentAlt,
                topLeft = androidx.compose.ui.geometry.Offset(i * (barWPx + gapPx), size.height - hPx),
                size = androidx.compose.ui.geometry.Size(barWPx, hPx),
                cornerRadius = corner,
            )
        }
    }
}

private fun formatTime(ms: Long): String {
    val total = (ms / 1000).coerceAtLeast(0)
    return "${total / 60}:${(total % 60).toString().padStart(2, '0')}"
}

@Composable
private fun Tag(
    text: String,
    accent: Boolean = false,
) {
    Text(
        text,
        fontSize = PanelTokens.Meta,
        fontWeight = FontWeight.Bold,
        color = if (accent) PanelTokens.OnAccent else PanelTokens.Text,
        modifier = Modifier
            .clip(RoundedCornerShape(4.dp))
            .background(if (accent) PanelTokens.AccentAlt else PanelTokens.Highlight)
            .padding(horizontal = PanelTokens.GapSm, vertical = 2.dp),
    )
}

@Composable
private fun CircleButton(
    label: String,
    primary: Boolean = false,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .size(if (primary) 44.dp else 36.dp)
            .clip(CircleShape)
            .background(if (primary) PanelTokens.Accent else PanelTokens.SurfaceRaised)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            label,
            fontSize = if (primary) PanelTokens.Heading else PanelTokens.Meta,
            color = if (primary) PanelTokens.OnAccent else PanelTokens.Text,
        )
    }
}
