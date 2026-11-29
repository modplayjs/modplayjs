// Deterministic cover-art stand-in for tracker modules: the engine reports
// artwork.kind "generated" semantics — tracker files carry no art, so a
// per-format gradient tile gives the transport UI (and the SMTC display) the
// visual anchor album art gives a normal music player.
//
// Mirrors the Android host's accentColor() (apps/android/app/src/main/java/
// com/bitti06/modplayjs/ui/Ui.kt): hue = (Java-style hash of the uppercased
// seed) % 360, HSV(saturation 0.55, value 0.98). The seed there is
// track.format (PlayerScreens.kt / App.kt call sites).
//
// Encoding is the documented imaging path
// (learn.microsoft.com/windows/apps/develop/media-authoring-processing/imaging):
// BitmapEncoder.CreateAsync(PngEncoderId, stream) -> SetPixelData(Bgra8, ...)
// -> FlushAsync; the SMTC display takes the result via
// RandomAccessStreamReference.CreateFromStream.
using System;
using System.Threading.Tasks;
using Windows.Graphics.Imaging;
using Windows.Storage.Streams;

namespace ModplayXbox;

internal static class ArtworkTile
{
    private const int Size = 256;

    /// <summary>Kotlin-compatible String.hashCode() over the uppercased seed.</summary>
    private static float HueFor(string seed)
    {
        int hash = 0;
        foreach (char ch in seed.ToUpperInvariant()) hash = hash * 31 + ch;
        return (uint)hash % 360u;
    }

    // HSV -> RGB (the same HSV model as Kotlin's Color.hsv).
    private static void HsvToRgb(float h, float s, float v, out byte r, out byte g, out byte b)
    {
        float c = v * s;
        float hp = ((h % 360f) + 360f) % 360f / 60f;
        float x = c * (1f - Math.Abs(hp % 2f - 1f));
        float r1, g1, b1;
        if (hp < 1) { r1 = c; g1 = x; b1 = 0; }
        else if (hp < 2) { r1 = x; g1 = c; b1 = 0; }
        else if (hp < 3) { r1 = 0; g1 = c; b1 = x; }
        else if (hp < 4) { r1 = 0; g1 = x; b1 = c; }
        else if (hp < 5) { r1 = x; g1 = 0; b1 = c; }
        else { r1 = c; g1 = 0; b1 = x; }
        float m = v - c;
        r = (byte)Math.Clamp((r1 + m) * 255f, 0f, 255f);
        g = (byte)Math.Clamp((g1 + m) * 255f, 0f, 255f);
        b = (byte)Math.Clamp((b1 + m) * 255f, 0f, 255f);
    }

    /// <summary>Vertical gradient from the accent colour to its dark variant.</summary>
    private static byte[] BuildGradient(float hue)
    {
        HsvToRgb(hue, 0.55f, 0.98f, out byte rTop, out byte gTop, out byte bTop);
        HsvToRgb(hue, 0.65f, 0.45f, out byte rBot, out byte gBot, out byte bBot);
        var pixels = new byte[Size * Size * 4];
        for (int y = 0; y < Size; y++)
        {
            float t = y / (float)(Size - 1);
            byte r = (byte)(rTop + (rBot - rTop) * t);
            byte g = (byte)(gTop + (gBot - gTop) * t);
            byte b = (byte)(bTop + (bBot - bTop) * t);
            for (int x = 0; x < Size; x++)
            {
                int i = (y * Size + x) * 4;
                pixels[i] = b;
                pixels[i + 1] = g;
                pixels[i + 2] = r;
                pixels[i + 3] = 0xff; // opaque
            }
        }
        return pixels;
    }

    /// <summary>
    /// PNG tile reference for the SMTC display updater. Null on failure — the
    /// metadata text alone still renders. The stream stays alive inside the
    /// reference, so it is deliberately not disposed here.
    /// </summary>
    internal static async Task<RandomAccessStreamReference?> CreateAsync(string seed)
    {
        try
        {
            byte[] pixels = BuildGradient(HueFor(seed));
            var stream = new InMemoryRandomAccessStream();
            BitmapEncoder encoder = await BitmapEncoder.CreateAsync(BitmapEncoder.PngEncoderId, stream);
            encoder.SetPixelData(
                BitmapPixelFormat.Bgra8,
                BitmapAlphaMode.Premultiplied,
                Size,
                Size,
                96,
                96,
                pixels);
            await encoder.FlushAsync();
            stream.Seek(0);
            return RandomAccessStreamReference.CreateFromStream(stream);
        }
        catch
        {
            return null;
        }
    }
}
