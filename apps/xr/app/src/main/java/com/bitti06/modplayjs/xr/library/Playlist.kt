package com.bitti06.modplayjs.xr.library

import com.bitti06.modplayjs.xr.play.XrPlayer
import kotlin.random.Random

/**
 * Queue and transport order, mirroring the phone app: repeat off/all/one,
 * shuffle, auto-advance and jam mode. The player reports end-of-module, this
 * class decides what plays next.
 */
class Playlist(
    private val library: Library,
    private val player: XrPlayer,
    private val onChanged: () -> Unit = {},
) {

    /** Bumped on every queue/index change so the queue panel recomposes. */
    val version = kotlinx.coroutines.flow.MutableStateFlow(0)

    var tracks: List<TrackFile> = emptyList()
        private set

    var index: Int = -1
        private set

    var repeat: String = "off"
    var shuffle: Boolean = false
    var autoAdvance: Boolean = true
    var jamMode: Boolean = false

    fun playAt(list: List<TrackFile>, position: Int) {
        tracks = list
        index = position.coerceIn(0, (list.size - 1).coerceAtLeast(0))
        version.value += 1
        load()
    }

    /** Play an entry of the current queue, from the queue panel. */
    fun playIndex(position: Int) {
        if (tracks.isEmpty()) return
        index = position.coerceIn(0, tracks.size - 1)
        version.value += 1
        load()
    }

    private fun syncPlaybackSettings() {
        player.settingsSnapshot().playback.let {
            repeat = it.repeat
            shuffle = it.shuffle
            autoAdvance = it.autoAdvance
            jamMode = it.jamMode
        }
    }

    /** Called by the player when the module ends. */
    fun onEnded() {
        version.value += 1
        syncPlaybackSettings()
        when (repeat) {
            "one" -> load()
            "all" -> next()
            else -> if (autoAdvance && index < tracks.size - 1) next() else player.stopPlayback()
        }
    }

    fun next() {
        if (tracks.isEmpty()) return
        syncPlaybackSettings()
        index =
            if (shuffle && tracks.size > 1) {
                var next = index
                while (next == index) next = Random.nextInt(tracks.size)
                next
            } else {
                (index + 1) % tracks.size
            }
        version.value += 1
        load()
    }

    fun previous() {
        if (tracks.isEmpty()) return
        index = if (index <= 0) tracks.size - 1 else index - 1
        version.value += 1
        load()
    }

    private fun load() {
        val track = tracks.getOrNull(index) ?: return
        try {
            syncPlaybackSettings()
            val bytes = library.read(track)
            player.load(bytes, track.filename, track.format, autoPlay = true)
            player.setJamMode(jamMode)
            library.recordPlay(track.uri)
            onChanged()
        } catch (e: Exception) {
            android.util.Log.e("modplay-xr", "Failed to load track '${track.title}' (${track.uri})", e)
        }
    }
}
