// Offline library scanner for the Xbox shell (P1): enumerate tracker modules
// on USB drives and cache the list locally. 100% offline — no network, no
// index service, no capability beyond what the package already declares.
//
// Access model is the documented one for removable storage
// (learn.microsoft.com/windows/apps/package-and-deploy/
// app-capability-declarations): `uap:Capability removableStorage` grants
// programmatic access to files on removable storage "filtered to the
// file-type associations declared in the package manifest" — our
// `modplaymodules` FileTypeAssociation covers exactly SupportedFileTypes, so
// KnownFolders.RemovableDevices enumeration and GetFileFromPathAsync work
// without any further capability. The local Music library is scanned under
// `uap:Capability musicLibrary` (KnownFolders.MusicLibrary's documented
// requirement; the jukebox-style "programmatic access" scenario the
// capability page describes) — still entirely offline.
//
// Cache: ApplicationData.Current.LocalFolder/library-cache.json via the
// System.Text.Json source generator (the reflection serializer is not
// Native-AOT friendly). The cache records the engine's engineVersion — the
// out-android contract says "The app rescans its library when it changes".
using System;
using System.Collections.Generic;
using System.Text.Json.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Windows.Storage;
using Windows.Storage.Search;

namespace ModplayXbox;

internal sealed class LibraryEntry
{
    public string Path { get; set; } = "";
    public string DisplayName { get; set; } = "";
    public string Folder { get; set; } = "";
    public long SizeBytes { get; set; }
}

internal sealed class LibraryCache
{
    public string EngineVersion { get; set; } = "";
    public List<LibraryEntry> Entries { get; set; } = new();
}

[JsonSerializable(typeof(LibraryCache))]
internal partial class LibraryCacheJsonContext : JsonSerializerContext
{
}

internal static class LibraryScanner
{
    /// <summary>Same list as the file picker and the manifest's FileTypeAssociation.</summary>
    internal static readonly IReadOnlyList<string> SupportedFileTypes = new[]
    {
        ".mod", ".s3m", ".xm", ".it", ".mtm", ".stm", ".669", ".med",
        ".mo3", ".fc13", ".fc14", ".sid", ".wav", ".mp3", ".ogg",
    };

    private const string CacheFileName = "library-cache.json";
    private const int MaxDepth = 8;

    /// <summary>
    /// Walks every removable device (each subfolder of RemovableDevices is one
    /// drive) plus the local Music library, collecting SupportedFileTypes
    /// files. Cancellation is checked between folders; unreadable folders are
    /// skipped, not fatal.
    /// </summary>
    internal static async Task<List<LibraryEntry>> ScanAsync(CancellationToken ct)
    {
        var entries = new List<LibraryEntry>();
        var options = new QueryOptions(CommonFileQuery.DefaultQuery, new List<string>(SupportedFileTypes));
        var drives = await KnownFolders.RemovableDevices.GetFoldersAsync();
        foreach (var drive in drives)
        {
            ct.ThrowIfCancellationRequested();
            await ScanFolderAsync(drive, drive.Name, options, 0, entries, ct);
        }
        // Local Music library (musicLibrary capability). Library queries
        // transparently include any SD-card library folders as well, without
        // a removableStorage requirement (Music/Pictures/Videos libraries doc).
        try
        {
            await ScanFolderAsync(KnownFolders.MusicLibrary, "Music", options, 0, entries, ct);
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch
        {
            // No musicLibrary access at runtime: the USB entries still stand.
        }
        return entries;
    }

    private static async Task ScanFolderAsync(
        StorageFolder folder,
        string label,
        QueryOptions options,
        int depth,
        List<LibraryEntry> entries,
        CancellationToken ct)
    {
        if (depth > MaxDepth) return;
        try
        {
            foreach (var file in await folder.CreateFileQueryWithOptions(options).GetFilesAsync())
            {
                ct.ThrowIfCancellationRequested();
                entries.Add(new LibraryEntry
                {
                    Path = file.Path,
                    DisplayName = file.Name,
                    Folder = label,
                    SizeBytes = (long)(await file.GetBasicPropertiesAsync()).Size,
                });
            }
            foreach (var sub in await folder.GetFoldersAsync())
            {
                ct.ThrowIfCancellationRequested();
                await ScanFolderAsync(sub, label + " / " + sub.Name, options, depth + 1, entries, ct);
            }
        }
        catch (OperationCanceledException)
        {
            throw;
        }
        catch
        {
            // An unreadable folder (permissions, yanked drive) skips only that
            // subtree; the scan continues.
        }
    }

    /// <summary>Returns null when there is no usable cache.</summary>
    internal static async Task<LibraryCache?> LoadCacheAsync()
    {
        try
        {
            var file = await ApplicationData.Current.LocalFolder.GetFileAsync(CacheFileName);
            string json = await FileIO.ReadTextAsync(file);
            return System.Text.Json.JsonSerializer.Deserialize(json, LibraryCacheJsonContext.Default.LibraryCache);
        }
        catch
        {
            return null;
        }
    }

    internal static async Task SaveCacheAsync(LibraryCache cache)
    {
        try
        {
            var file = await ApplicationData.Current.LocalFolder.CreateFileAsync(
                CacheFileName, CreationCollisionOption.ReplaceExisting);
            await FileIO.WriteTextAsync(
                file, System.Text.Json.JsonSerializer.Serialize(cache, LibraryCacheJsonContext.Default.LibraryCache));
        }
        catch
        {
            // A failed cache write only costs a rescan next launch.
        }
    }
}
