// ChakraCore JSRT bridge for the Xbox shell. This is the equivalent of
// apps/android/app/src/main/cpp/v8_jni.cpp: the engine bundle (engine.js, the
// esbuild IIFE of apps/android/engine/src/engine-monolith.ts) runs headless in
// an embedded JS runtime, and the shell talks to it through the same small
// surface the Android host exposes over JNI.
//
// Runtime choice is verified, not assumed: Microsoft's ChakraCore wiki states
// "For both Native and .NET projects, these files include ChakraCore.dll ...
// .NET projects will need to implement a PInvoke layer to call into the native
// ChakraCore.dll" (https://github.com/chakra-core/ChakraCore/wiki/NuGet-Packages).
// This file is that P/Invoke layer.
//
// Every declaration below matches ChakraCommon.h / ChakraCommonWindows.h from
// Microsoft.ChakraCore.vc140 1.11.24, which scripts/fetch-chakracore.mjs
// unpacks into third_party/chakracore/include/ (SHA256-pinned there). Types:
//   typedef void *JsRef;               typedef JsRef JsValueRef / JsContextRef / JsPropertyIdRef;
//   typedef void *JsRuntimeHandle;
//   typedef DWORD_PTR ChakraCookie;    typedef ChakraCookie JsSourceContext;
//   JS_SOURCE_CONTEXT_NONE = (JsSourceContext)-1
// STDAPI_(JsErrorCode) is __stdcall; the app targets x64 only (Xbox dropped
// x86: https://learn.microsoft.com/en-us/windows/uwp/xbox-apps/frequently-asked-questions),
// where the calling convention is uniform.
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

namespace ModplayXbox;

internal static partial class Jsrt
{
    private const string Dll = "ChakraCore";

    // ChakraCommon.h: JsRuntimeAttributeNone = 0x00000000
    internal const int RuntimeAttributeNone = 0;

    // ChakraCommon.h: #define JS_SOURCE_CONTEXT_NONE (JsSourceContext)-1
    internal static readonly nuint SourceContextNone = unchecked((nuint)(-1));

    [LibraryImport(Dll)]
    internal static partial int JsCreateRuntime(int attributes, nint threadService, out nint runtime);

    [LibraryImport(Dll)]
    internal static partial int JsDisposeRuntime(nint runtime);

    [LibraryImport(Dll)]
    internal static partial int JsCreateContext(nint runtime, out nint newContext);

    [LibraryImport(Dll)]
    internal static partial int JsSetCurrentContext(nint context);

    // ChakraCommonWindows.h
    [LibraryImport(Dll, StringMarshalling = StringMarshalling.Utf16)]
    internal static partial int JsRunScript(string script, nuint sourceContext, string sourceUrl, out nint result);

    [LibraryImport(Dll)]
    internal static partial int JsGetGlobalObject(out nint globalObject);

    [LibraryImport(Dll)]
    internal static partial int JsGetUndefinedValue(out nint undefinedValue);

    // ChakraCommon.h: JsCreatePropertyId(const char *name, size_t length, ...) —
    // the name is ASCII/UTF-8, length in bytes.
    [LibraryImport(Dll)]
    internal static partial int JsCreatePropertyId(byte[] name, nuint length, out nint propertyId);

    [LibraryImport(Dll)]
    internal static partial int JsGetProperty(nint obj, nint propertyId, out nint value);

    // arguments[0] is thisArg (or undefined); argumentCount is unsigned short.
    [LibraryImport(Dll)]
    internal static partial int JsCallFunction(nint function, nint[] arguments, ushort argumentCount, out nint result);

    [LibraryImport(Dll)]
    internal static partial int JsIntToNumber(int intValue, out nint value);

    [LibraryImport(Dll)]
    internal static partial int JsNumberToInt(nint value, out int intValue);

    [LibraryImport(Dll)]
    internal static partial int JsCreateExternalArrayBuffer(nint data, uint byteLength, nint finalizeCallback, nint callbackState, out nint result);

    [LibraryImport(Dll, StringMarshalling = StringMarshalling.Utf16)]
    internal static partial int JsPointerToString(string stringValue, nuint stringLength, out nint value);

    [LibraryImport(Dll)]
    internal static partial int JsStringToPointer(nint value, out nint stringValue, out nuint stringLength);

    [LibraryImport(Dll)]
    internal static partial int JsConvertValueToString(nint value, out nint stringValue);
}

/// <summary>
/// One JS runtime (isolate) with the modplayjs engine loaded. Not thread-safe:
/// every call must happen on the single engine thread that constructed it
/// (the JS context is bound to that thread), same discipline as the Android
/// host's single V8 executor thread in PlaybackSession.renderLoop.
/// </summary>
internal sealed class ModplayEngine : IDisposable
{
    // Small shim installed after engine.js. It exists so the C# side only ever
    // calls four functions with plain arguments: the engine's own API
    // (globalThis.__modplay, apps/android/engine/src/engine-entry.ts) takes a
    // Uint8Array for load() and returns a Float32Array from render(), and a
    // JsCreateExternalArrayBuffer-backed ArrayBuffer is the zero-copy bridge
    // for both directions.
    private const string HostShim = """
        globalThis.__host = {
          load: function (buf, name) { globalThis.__modplay.load(new Uint8Array(buf), name); },
          renderInto: function (outBuf, frames) {
            const r = globalThis.__modplay.render(frames);
            const max = outBuf.byteLength >> 2;
            const n = r.length < max ? r.length : max;
            if (n > 0) new Float32Array(outBuf, 0, n).set(r.subarray(0, n));
            return n;
          },
          command: function (json) { return globalThis.__modplay.command(json); },
          snapshot: function () { return globalThis.__modplay.snapshot(); }
        };
        """;

    private readonly nint _runtime;
    private nint _context;
    private readonly nint _hostLoad;
    private readonly nint _hostRenderInto;
    private readonly nint _hostCommand;
    private readonly nint _hostSnapshot;

    // PCM staging: the engine writes interleaved stereo floats straight into
    // _renderFloats through the external ArrayBuffer; the shell reads up to
    // RenderFloatsWritten of them after each RenderInto call.
    private readonly float[] _renderFloats;
    private readonly GCHandle _renderPin;

    // Loaded module bytes stay pinned for the runtime's lifetime: engine-entry
    // keeps references (e.g. sidBytes) into the Uint8Array view of this buffer.
    private readonly List<GCHandle> _modulePins = new();

    internal const int MaxRenderFrames = 4096;

    internal ModplayEngine(string engineScript)
    {
        _renderFloats = new float[MaxRenderFrames * 2];
        _renderPin = GCHandle.Alloc(_renderFloats, GCHandleType.Pinned);

        Check(Jsrt.JsCreateRuntime(Jsrt.RuntimeAttributeNone, 0, out _runtime), "JsCreateRuntime");
        Check(Jsrt.JsCreateContext(_runtime, out _context), "JsCreateContext");
        Check(Jsrt.JsSetCurrentContext(_context), "JsSetCurrentContext");

        Check(Jsrt.JsRunScript(engineScript, Jsrt.SourceContextNone, "engine.js", out _), "JsRunScript(engine.js)");
        Check(Jsrt.JsRunScript(HostShim, Jsrt.SourceContextNone, "host-shim.js", out _), "JsRunScript(host-shim.js)");

        _hostLoad = GetHostFunction("load");
        _hostRenderInto = GetHostFunction("renderInto");
        _hostCommand = GetHostFunction("command");
        _hostSnapshot = GetHostFunction("snapshot");
    }

    internal float[] RenderFloats => _renderFloats;

    /// <summary>Loads a module (or streamed file) as __modplay.load(bytes, name).</summary>
    internal void Load(byte[] bytes, string name)
    {
        Enter();
        var pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        _modulePins.Add(pin);
        Check(Jsrt.JsCreateExternalArrayBuffer(pin.AddrOfPinnedObject(), (uint)bytes.Length, 0, 0, out var buf), "JsCreateExternalArrayBuffer(module)");
        Check(Jsrt.JsPointerToString(name, (nuint)name.Length, out var nameVal), "JsPointerToString(name)");
        var args = new nint[] { 0, buf, nameVal };
        Check(Jsrt.JsCallFunction(_hostLoad, args, 3, out _), "call __host.load");
        // P2: __modplay.load replaces all engine module state (including the
        // sidBytes/midBytes views into the previous buffer), so once the call
        // has returned the older pins are unreferenced — free everything but
        // the module just loaded. Before this the list grew with every track.
        for (int i = 0; i < _modulePins.Count - 1; i++) _modulePins[i].Free();
        _modulePins.RemoveRange(0, _modulePins.Count - 1);
    }

    /// <summary>
    /// Renders up to <paramref name="frames"/> stereo frames into RenderFloats.
    /// Returns the number of interleaved floats written (0 = ended/not playing,
    /// mirroring engine-entry's render()).
    /// </summary>
    internal int RenderInto(int frames)
    {
        Enter();
        Check(Jsrt.JsCreateExternalArrayBuffer(_renderPin.AddrOfPinnedObject(), (uint)(_renderFloats.Length * sizeof(float)), 0, 0, out var buf), "JsCreateExternalArrayBuffer(render)");
        Check(Jsrt.JsIntToNumber(frames, out var framesVal), "JsIntToNumber");
        var args = new nint[] { 0, buf, framesVal };
        Check(Jsrt.JsCallFunction(_hostRenderInto, args, 3, out var result), "call __host.renderInto");
        Check(Jsrt.JsNumberToInt(result, out var written), "JsNumberToInt(renderInto)");
        return written;
    }

    /// <summary>Runs one out-android JSON command; returns the JSON reply.</summary>
    internal string Command(string json)
    {
        Enter();
        Check(Jsrt.JsPointerToString(json, (nuint)json.Length, out var jsonVal), "JsPointerToString(json)");
        var args = new nint[] { 0, jsonVal };
        Check(Jsrt.JsCallFunction(_hostCommand, args, 2, out var result), "call __host.command");
        return ToManagedString(result);
    }

    /// <summary>Returns the out-android snapshot JSON.</summary>
    internal string Snapshot()
    {
        Enter();
        Check(Jsrt.JsCallFunction(_hostSnapshot, new nint[] { 0 }, 1, out var result), "call __host.snapshot");
        return ToManagedString(result);
    }

    public void Dispose()
    {
        Jsrt.JsDisposeRuntime(_runtime);
        _renderPin.Free();
        foreach (var pin in _modulePins) pin.Free();
        _modulePins.Clear();
    }

    private void Enter() => Check(Jsrt.JsSetCurrentContext(_context), "JsSetCurrentContext");

    private nint GetHostFunction(string name)
    {
        Check(Jsrt.JsGetGlobalObject(out var global), "JsGetGlobalObject");
        Check(Jsrt.JsCreatePropertyId(Encoding.UTF8.GetBytes("__host"), 6, out var hostId), "JsCreatePropertyId(__host)");
        Check(Jsrt.JsGetProperty(global, hostId, out var host), "JsGetProperty(__host)");
        Check(Jsrt.JsCreatePropertyId(Encoding.UTF8.GetBytes(name), (nuint)Encoding.UTF8.GetByteCount(name), out var fnId), $"JsCreatePropertyId({name})");
        Check(Jsrt.JsGetProperty(host, fnId, out var fn), $"JsGetProperty({name})");
        return fn;
    }

    private static string ToManagedString(nint value)
    {
        Check(Jsrt.JsConvertValueToString(value, out var str), "JsConvertValueToString");
        Check(Jsrt.JsStringToPointer(str, out var ptr, out var len), "JsStringToPointer");
        unsafe
        {
            return new string((char*)ptr, 0, (int)len);
        }
    }

    private static void Check(int code, string what)
    {
        if (code != 0) throw new InvalidOperationException($"{what} failed: JsErrorCode {code}");
    }
}
