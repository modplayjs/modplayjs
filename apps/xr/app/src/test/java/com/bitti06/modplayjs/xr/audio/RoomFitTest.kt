package com.bitti06.modplayjs.xr.audio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class RoomFitTest {

    @Test
    fun semanticAbsorptionOrdersOpenSoftHardSurfaces() {
        val open = RoomFit.absorptionForLabel("INVISIBLE_WALL_FACE")
        val couch = RoomFit.absorptionForLabel("COUCH")
        val wall = RoomFit.absorptionForLabel("WALL_FACE")
        val glass = RoomFit.absorptionForLabel("WINDOW_FRAME")

        assertTrue(open > couch)
        assertTrue(couch > wall)
        assertTrue(wall > glass)
    }

    @Test
    fun openRayFractionRaisesEffectiveAbsorption() {
        val closed = RoomFit.effectiveAbsorption(0.20f, 0f)
        val halfOpen = RoomFit.effectiveAbsorption(0.20f, 0.5f)
        val wideOpen = RoomFit.effectiveAbsorption(0.20f, 1.0f)

        assertEquals(0.20f, closed, 1e-4f)
        assertEquals(0.55f, halfOpen, 1e-4f)
        assertEquals(0.90f, wideOpen, 1e-4f)
    }

    @Test
    fun refineReverbBoxLowersEffectiveHeightForSlopedCeiling() {
        val base = floatArrayOf(5f, 4f, 3.6f)
        val horiz = FloatArray(72) { 2.2f }
        val up = floatArrayOf(0.8f, 0.9f, 1.0f, 1.1f)
        val down = floatArrayOf(1.2f, 1.2f, 1.2f, 1.2f)

        val refined = RoomFit.refineReverbBox(base, horiz, up, down, hasFloorPolygon = true, maxWallDistance = 12f)
        assertEquals(5f, refined[0], 1e-4f)
        assertEquals(4f, refined[1], 1e-4f)
        assertEquals(2.15f, refined[2], 0.01f)
    }

    @Test
    fun refineReverbBoxEstimatesWidthFromHorizontalRaysWhenNoFloorPolygon() {
        val base = floatArrayOf(10f, 10f, 2.8f)
        val horiz = FloatArray(72) { 1.8f }
        val refined = RoomFit.refineReverbBox(
            baseBox = base,
            horizontalDistances = horiz,
            upHeights = FloatArray(0),
            downDepths = FloatArray(0),
            hasFloorPolygon = false,
            maxWallDistance = 12f,
        )
        assertEquals(3.6f, refined[0], 0.01f)
        assertEquals(3.6f, refined[1], 0.01f)
        assertEquals(2.8f, refined[2], 0.01f)
    }
}
