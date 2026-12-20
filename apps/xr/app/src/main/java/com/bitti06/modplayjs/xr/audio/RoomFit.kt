package com.bitti06.modplayjs.xr.audio

import com.meta.spatial.core.Vector2
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * Freeform room fitting.
 *
 * The MRUK outline is the truth: rooms are hourglass, L-shaped or worse, and
 * the bounding box is not the room. Area and perimeter come from the floor
 * outline and are computed in the plane's own 2D frame - they are invariant
 * to the coordinate offset and rotation between the room model and the app
 * space (which is why only metrics may cross over, never positions).
 */
object RoomFit {

    /** Shoelace area of a closed boundary outline, in m². */
    fun polygonArea(points: List<Vector2>): Float {
        if (points.size < 3) return 0f
        var sum = 0.0
        for (i in points.indices) {
            val a = points[i]
            val b = points[(i + 1) % points.size]
            sum += a.x.toDouble() * b.y - b.x.toDouble() * a.y
        }
        return abs(sum / 2.0).toFloat()
    }

    /** Perimeter of a closed boundary outline, in m. */
    fun polygonPerimeter(points: List<Vector2>): Float {
        if (points.size < 2) return 0f
        var sum = 0f
        for (i in points.indices) {
            val a = points[i]
            val b = points[(i + 1) % points.size]
            val dx = b.x - a.x
            val dy = b.y - a.y
            sum += sqrt(dx * dx + dy * dy)
        }
        return sum
    }

    /**
     * The box with the same volume and the same wall surface as the outline
     * extruded to [height], so the mixer's Sabine tail matches the real
     * shape:
     *
     *   volume:  w*d = A
     *   surface: 2wd + 2h(w+d) = 2A + hP   <=>   w+d = P/2
     *
     * i.e. the two roots of x² − (P/2)x + A = 0. Roundish outlines
     * (P² < 16A, e.g. near-circular) have no such box; the equal-area square
     * is used there and is within a few percent of the true surface.
     */
    fun equivalentBox(area: Float, perimeter: Float, height: Float): FloatArray {
        val halfP = perimeter / 2f
        val disc = halfP * halfP - 4f * area
        if (disc <= 0f) {
            val side = sqrt(area)
            return floatArrayOf(side, side, height)
        }
        val root = sqrt(disc)
        return floatArrayOf((halfP + root) / 2f, (halfP - root) / 2f, height)
    }

    /**
     * Mid-band acoustic absorption coefficient (0..1) for an MRUK semantic
     * label. Openings (doorways / invisible walls) approach 1.0 because sound
     * escapes rather than reflecting back into the room.
     */
    fun absorptionForLabel(label: String): Float =
        when (label.uppercase()) {
            "INVISIBLE_WALL_FACE", "DOOR_FRAME" -> 0.95f
            "BED", "COUCH", "CURTAIN" -> 0.65f
            "PLANT" -> 0.45f
            "STORAGE", "TABLE", "OTHER" -> 0.30f
            "FLOOR" -> 0.25f
            "WALL_FACE", "CEILING", "WALL_ART", "LAMP", "SCREEN", "GLOBAL_MESH" -> 0.14f
            "WINDOW_FRAME" -> 0.10f
            else -> 0.25f
        }

    /**
     * Combine surface-weighted room absorption with the fraction of open rays
     * (missing walls / open hallways / archways) so open-plan rooms do not get
     * an artificially boomy closed-box reverb tail.
     */
    fun effectiveAbsorption(surfaceWeightedAlpha: Float, openRayFraction: Float): Float {
        val alpha = surfaceWeightedAlpha.coerceIn(0.08f, 0.90f)
        val open = openRayFraction.coerceIn(0f, 1f)
        return (alpha * (1f - open) + 0.90f * open).coerceIn(0.08f, 0.90f)
    }

    /**
     * Refine [baseBox] ([w, d, h]) using actual 3D raycast hits for irregular,
     * sloped-ceiling (attic), or partially-scanned rooms:
     *
     * - Sloped ceilings: [baseBox] carries the bounding-box peak height, which
     *   overestimates volume under pitched roofs. Averaging measured vertical
     *   clearance from upward/downward rays yields the true effective height.
     * - Missing floor polygon: when MRUK had no closed floor outline, estimate
     *   equivalent width/depth from the RMS horizontal ray distances.
     */
    fun refineReverbBox(
        baseBox: FloatArray,
        horizontalDistances: FloatArray,
        upHeights: FloatArray,
        downDepths: FloatArray,
        hasFloorPolygon: Boolean,
        maxWallDistance: Float,
    ): FloatArray {
        var w = baseBox[0]
        var d = baseBox[1]
        var h = baseBox[2]

        var upSum = 0f
        var upCount = 0
        for (v in upHeights) {
            if (v > 0.1f && v < maxWallDistance * 0.95f) {
                upSum += v
                upCount++
            }
        }
        var dnSum = 0f
        var dnCount = 0
        for (v in downDepths) {
            if (v > 0.1f && v < maxWallDistance * 0.95f) {
                dnSum += v
                dnCount++
            }
        }
        if (upCount >= 3 && dnCount >= 3) {
            val measuredH = (upSum / upCount) + (dnSum / dnCount)
            // Keep within sensible room bounds and never exceed the bounding box peak.
            h = measuredH.coerceIn(1.6f, maxOf(h, 1.6f))
        }

        if (!hasFloorPolygon && horizontalDistances.isNotEmpty()) {
            var sqSum = 0.0
            var count = 0
            for (dist in horizontalDistances) {
                if (dist > 0.2f && dist < maxWallDistance * 0.95f) {
                    sqSum += dist.toDouble() * dist.toDouble()
                    count++
                }
            }
            if (count >= 8) {
                val rmsRadius = sqrt(sqSum / count).toFloat()
                val side = (rmsRadius * 2f).coerceIn(1.2f, maxWallDistance * 2f)
                w = side
                d = side
            }
        }

        return floatArrayOf(w, d, h)
    }

    /**
     * The six faces of an upright box (yaw around the vertical axis) as
     * reflection records: kind, centre, normal, halfWidth, halfHeight.
     * The u axis of a face rectangle is the horizontal in-plane axis of the
     * normal (n x up), which lines up with the box axes for every face.
     */
    fun boxFaces(
        kind: Float,
        cx: Float, cy: Float, cz: Float,
        yaw: Float,
        hx: Float, hy: Float, hz: Float,
    ): FloatArray {
        val c = kotlin.math.cos(yaw)
        val s = kotlin.math.sin(yaw)
        // Local -> world, inverse of the occlusion test's world -> panel.
        fun wx(x: Float, z: Float) = c * x + s * z
        fun wz(x: Float, z: Float) = -s * x + c * z
        val out = FloatArray(6 * 9)
        data class Face(val dx: Float, val dy: Float, val dz: Float, val nx: Float, val ny: Float, val nz: Float, val hw: Float, val hh: Float)
        val faces = arrayOf(
            Face(hx, 0f, 0f, 1f, 0f, 0f, hz, hy),
            Face(-hx, 0f, 0f, -1f, 0f, 0f, hz, hy),
            Face(0f, 0f, hz, 0f, 0f, 1f, hx, hy),
            Face(0f, 0f, -hz, 0f, 0f, -1f, hx, hy),
            Face(0f, hy, 0f, 0f, 1f, 0f, hx, hz),
            Face(0f, -hy, 0f, 0f, -1f, 0f, hx, hz),
        )
        for (i in faces.indices) {
            val f = faces[i]
            val o = i * 9
            out[o] = kind
            out[o + 1] = cx + wx(f.dx, f.dz)
            out[o + 2] = cy + f.dy
            out[o + 3] = cz + wz(f.dx, f.dz)
            out[o + 4] = wx(f.nx, f.nz)
            out[o + 5] = f.ny
            out[o + 6] = wz(f.nx, f.nz)
            out[o + 7] = f.hw
            out[o + 8] = f.hh
        }
        return out
    }
}
