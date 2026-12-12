// Shared helpers for the tests: throwaway folders and tiny audio files.

namespace AudioCentral.Tests;

// A fresh empty folder, removed when the test finishes.
public sealed class TempDir : IDisposable
{
  public string Path { get; } = Directory.CreateTempSubdirectory("audio-central-test-").FullName;

  public string this[params string[] parts] => System.IO.Path.Combine([Path, .. parts]);

  public void Dispose()
  {
    try
    {
      Directory.Delete(Path, recursive: true);
    }
    catch (IOException)
    {
      // Something still has a file open; the system's temp cleanup will get it.
    }
  }
}

// For what the app finishes in the background: waits for it to be so, however slow the
// computer is, instead of guessing how long it takes.
public static class Wait
{
  public static async Task Until(Func<bool> done, double seconds = 20)
  {
    var clock = System.Diagnostics.Stopwatch.StartNew();
    while (!done())
    {
      if (clock.Elapsed.TotalSeconds > seconds) throw new TimeoutException("Gave up waiting");
      await Task.Delay(20);
    }
  }
}

public static class Audio
{
  // Writes a short silent WAV file (16-bit mono PCM). It has no tags, so the library
  // falls back to guessing artist, album and title from the folder and file names.
  public static string WriteWav(string file, double seconds = 0.1, int sampleRate = 8000)
  {
    Directory.CreateDirectory(Path.GetDirectoryName(file)!);
    var samples = (int)Math.Round(seconds * sampleRate);
    var dataSize = samples * 2;
    using var w = new BinaryWriter(File.Create(file));
    w.Write("RIFF"u8);
    w.Write(36 + dataSize);
    w.Write("WAVEfmt "u8);
    w.Write(16);                  // fmt chunk size
    w.Write((short)1);            // PCM
    w.Write((short)1);            // mono
    w.Write(sampleRate);
    w.Write(sampleRate * 2);
    w.Write((short)2);            // block align
    w.Write((short)16);           // bits per sample
    w.Write("data"u8);
    w.Write(dataSize);
    w.Write(new byte[dataSize]);
    return file;
  }
}
