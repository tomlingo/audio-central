// A FLAC encoder, for Apple Lossless songs converted for browsers and for CD rips.
//
// It writes each frame as soon as it's encoded, so what's written so far can already
// be played. The header at the start says the length and checksum are unknown; once
// the last frame is written they're filled in, if the output can seek.
//
// Each block of 4096 samples is predicted from the samples before it, by the best of
// FLAC's fixed predictors and a linear predictor worked out for the block, and what's
// left is Rice coded. Stereo is also tried as left and side, side and right, and mid
// and side. That's close to what the reference encoder does at its default level.
//
// See RFC 9639 for the format.

using System.Buffers.Binary;
using System.Security.Cryptography;

namespace AudioCentral.Audio;

public sealed class FlacEncoder : IDisposable
{
  public const int BlockSize = 4096;
  const int MaxLpcOrder = 12;
  const int LpcPrecision = 12;
  const int MaxPartitionOrder = 8;

  readonly Stream output;
  readonly long start;
  readonly int sampleRate, channels, bits, bytesPerSample;
  readonly int[][] block;
  readonly int[][] work;      // for stereo: left, right, mid, side
  readonly IncrementalHash md5 = IncrementalHash.CreateHash(HashAlgorithmName.MD5);
  readonly BitWriter frame = new();
  readonly byte[] pending;    // part of a sample frame left over from the last write
  int pendingLength;
  int filled;
  long samples;
  long frameNumber;
  int minFrame = int.MaxValue, maxFrame;
  bool finished;

  // Scratch space for choosing and writing subframes.
  readonly int[] residual = new int[BlockSize];
  readonly int[] bestResidual = new int[BlockSize];
  readonly double[] windowed = new double[BlockSize];
  readonly double[] window = new double[BlockSize];
  readonly ulong[] sums = new ulong[1 << MaxPartitionOrder];

  public FlacEncoder(Stream output, int sampleRate, int channels, int bitsPerSample)
  {
    if (bitsPerSample is not (16 or 24)) throw new NotSupportedException($"FLAC encoding of {bitsPerSample}-bit audio isn't supported");
    if (channels is < 1 or > 8) throw new NotSupportedException($"FLAC can't hold {channels} channels");
    if (sampleRate is < 1 or > 655350) throw new NotSupportedException($"FLAC can't hold a sample rate of {sampleRate}");
    this.output = output;
    this.sampleRate = sampleRate;
    this.channels = channels;
    bits = bitsPerSample;
    bytesPerSample = bits / 8;
    block = [.. Enumerable.Range(0, channels).Select(_ => new int[BlockSize])];
    work = [.. Enumerable.Range(0, 4).Select(_ => new int[BlockSize])];
    pending = new byte[bytesPerSample * channels];
    Tukey(window, 0.5);

    start = output.CanSeek ? output.Position : 0;
    var head = new byte[4 + 4 + 34];
    "fLaC"u8.CopyTo(head);
    WriteStreamInfo(head.AsSpan(4));
    output.Write(head);
  }

  // Just the frames for some audio, each with how many samples it holds, numbered from
  // firstFrame: for a stream made a piece at a time.
  public static List<(byte[] Data, int Samples)> Frames(ReadOnlySpan<byte> pcm, int sampleRate, int channels, int bitsPerSample, long firstFrame)
  {
    var output = new MemoryStream();
    using var flac = new FlacEncoder(output, sampleRate, channels, bitsPerSample) { frameNumber = firstFrame };
    var frames = new List<(byte[], int)>();
    var bytes = BlockSize * channels * bitsPerSample / 8;
    while (pcm.Length > 0)
    {
      var take = Math.Min(bytes, pcm.Length);
      output.SetLength(0);
      flac.Write(pcm[..take]);
      if (flac.filled > 0) flac.EncodeBlock();
      frames.Add((output.ToArray(), take / (channels * bitsPerSample / 8)));
      pcm = pcm[take..];
    }
    return frames;
  }

  // Little-endian signed PCM, interleaved, at the encoder's bit depth. Pieces needn't
  // end on a whole sample.
  public void Write(ReadOnlySpan<byte> pcm)
  {
    if (finished) throw new InvalidOperationException("The encoder has finished");
    md5.AppendData(pcm);
    var frameBytes = pending.Length;
    if (pendingLength > 0)
    {
      var take = Math.Min(frameBytes - pendingLength, pcm.Length);
      pcm[..take].CopyTo(pending.AsSpan(pendingLength));
      pendingLength += take;
      pcm = pcm[take..];
      if (pendingLength < frameBytes) return;
      Take(pending);
      pendingLength = 0;
    }
    var whole = pcm.Length / frameBytes * frameBytes;
    Take(pcm[..whole]);
    pcm[whole..].CopyTo(pending);
    pendingLength = pcm.Length - whole;
  }

  void Take(ReadOnlySpan<byte> pcm)
  {
    var frameBytes = pending.Length;
    for (var at = 0; at < pcm.Length; at += frameBytes)
    {
      for (var c = 0; c < channels; c++)
      {
        var b = pcm.Slice(at + c * bytesPerSample, bytesPerSample);
        block[c][filled] = bits == 16 ? BinaryPrimitives.ReadInt16LittleEndian(b) : (b[0] | b[1] << 8 | (sbyte)b[2] << 16);
      }
      if (++filled == BlockSize) EncodeBlock();
    }
  }

  // Writes the last block and fills in the header. Call once all audio is written.
  public void Finish()
  {
    if (finished) return;
    if (pendingLength > 0) throw new InvalidDataException("The audio ended part way through a sample");
    if (filled > 0) EncodeBlock();
    finished = true;
    output.Flush();
    if (!output.CanSeek) return;
    var end = output.Position;
    var info = new byte[34];
    WriteStreamInfo(info, md5.GetHashAndReset());
    output.Position = start + 8;
    output.Write(info);
    output.Position = end;
    output.Flush();
  }

  public void Dispose() => md5.Dispose();

  void WriteStreamInfo(Span<byte> into, byte[]? checksum = null)
  {
    // The block header: last metadata block, type 0, 34 bytes.
    var w = new BitWriter();
    if (into.Length == 38)
    {
      w.Write(0x80, 8);
      w.Write(34, 24);
    }
    w.Write(BlockSize, 16);
    w.Write(BlockSize, 16);
    w.Write(checksum is null || maxFrame == 0 ? 0u : (uint)minFrame, 24);
    w.Write(checksum is null ? 0u : (uint)maxFrame, 24);
    w.Write((uint)sampleRate, 20);
    w.Write((uint)channels - 1, 3);
    w.Write((uint)bits - 1, 5);
    var total = checksum is null ? 0 : samples;
    w.Write((uint)(total >> 32), 4);
    w.Write((uint)total, 32);
    var bytes = w.Bytes;
    bytes.CopyTo(into);
    (checksum ?? new byte[16]).CopyTo(into[bytes.Length..]);
  }

  // ---- Frames ----

  void EncodeBlock()
  {
    var n = filled;
    filled = 0;
    var w = frame;
    w.Reset();

    // Choose how to code the channels.
    int assignment;
    Choice[] chosen;
    if (channels == 2)
    {
      var (l, r, m, s) = (work[0], work[1], work[2], work[3]);
      for (var i = 0; i < n; i++)
      {
        int a = block[0][i], b = block[1][i];
        l[i] = a;
        r[i] = b;
        m[i] = (a + b) >> 1;
        s[i] = a - b;
      }
      var left = Best(l, n, bits);
      var right = Best(r, n, bits);
      var mid = Best(m, n, bits);
      var side = Best(s, n, bits + 1);
      (assignment, chosen) = new[]
      {
        (0b0001, new[] { left, right }),
        (0b1000, new[] { left, side }),
        (0b1001, new[] { side, right }),
        (0b1010, new[] { mid, side }),
      }.MinBy(o => o.Item2[0].Bits + o.Item2[1].Bits);
    }
    else
    {
      assignment = channels - 1;
      chosen = [.. Enumerable.Range(0, channels).Select(c => Best(block[c], n, bits))];
    }

    // Header.
    w.Write(0xFFF8, 16);    // sync code, fixed block size
    var sizeCode = n == BlockSize ? 0b1100 : 0b0111;
    w.Write((uint)sizeCode, 4);
    w.Write(SampleRateCode(sampleRate), 4);
    w.Write((uint)assignment, 4);
    w.Write(bits == 16 ? 0b100u : 0b110u, 3);
    w.Write(0, 1);
    WriteCodedNumber(w, frameNumber++);
    if (sizeCode == 0b0111) w.Write((uint)n - 1, 16);
    w.Write(Crc8(w.Bytes), 8);

    // Subframes, each worked out again as it's written.
    foreach (var c in chosen) WriteSubframe(w, c, n);

    w.AlignToByte();
    var crc = Crc16(w.Bytes);
    w.Write(crc, 16);
    var bytes = w.Bytes;
    output.Write(bytes);
    minFrame = Math.Min(minFrame, bytes.Length);
    maxFrame = Math.Max(maxFrame, bytes.Length);
    samples += n;
  }

  static uint SampleRateCode(int rate) => rate switch
  {
    88200 => 0b0001, 176400 => 0b0010, 192000 => 0b0011, 8000 => 0b0100, 16000 => 0b0101, 22050 => 0b0110,
    24000 => 0b0111, 32000 => 0b1000, 44100 => 0b1001, 48000 => 0b1010, 96000 => 0b1011,
    _ => 0b0000,    // as in the header
  };

  // The frame number, coded like UTF-8 (up to 36 bits).
  static void WriteCodedNumber(BitWriter w, long value)
  {
    var v = (ulong)value;
    if (v < 0x80)
    {
      w.Write((uint)v, 8);
      return;
    }
    var count = v < 0x800 ? 2 : v < 0x10000 ? 3 : v < 0x200000 ? 4 : v < 0x4000000 ? 5 : v < 0x80000000 ? 6 : 7;
    var shift = 6 * (count - 1);
    w.Write((uint)((0xFF00 >> count) & 0xFF) | (uint)(v >> shift), 8);
    for (var i = count - 2; i >= 0; i--) w.Write(0x80 | (uint)((v >> (6 * i)) & 0x3F), 8);
  }

  // ---- Choosing a subframe ----

  enum Kind { Constant, Verbatim, Fixed, Lpc }

  sealed record Choice(int[] Samples, int Bps, Kind Kind, int Order, int[]? Coefficients, int Shift, long Bits);

  Choice Best(int[] x, int n, int bps)
  {
    var allSame = true;
    for (var i = 1; i < n && allSame; i++) allSame = x[i] == x[0];
    if (allSame) return new Choice(x, bps, Kind.Constant, 0, null, 0, 8 + bps);

    var best = new Choice(x, bps, Kind.Verbatim, 0, null, 0, 8 + (long)n * bps);

    // The fixed predictor whose output is smallest.
    var fixedOrder = BestFixedOrder(x, n);
    if (n > fixedOrder)
    {
      FixedResidual(x, n, fixedOrder, residual);
      var cost = 8 + (long)fixedOrder * bps + ResidualBits(residual, n, fixedOrder, out _, out _);
      if (cost < best.Bits) best = new Choice(x, bps, Kind.Fixed, fixedOrder, null, 0, cost);
    }

    // A linear predictor fitted to this block.
    if (n > MaxLpcOrder * 2 && Lpc(x, n, bps) is (int order, int[] q, int shift))
    {
      if (LpcResidual(x, n, q, shift, residual))
      {
        var cost = 8 + (long)order * bps + 4 + 5 + (long)order * LpcPrecision + ResidualBits(residual, n, order, out _, out _);
        if (cost < best.Bits) best = new Choice(x, bps, Kind.Lpc, order, q, shift, cost);
      }
    }
    return best;
  }

  static int BestFixedOrder(int[] x, int n)
  {
    // Sums of the size of each fixed predictor's output, as libFLAC does.
    long e0 = 0, e1 = 0, e2 = 0, e3 = 0, e4 = 0;
    for (var i = 4; i < n; i++)
    {
      long a = x[i], b = x[i - 1], c = x[i - 2], d = x[i - 3], e = x[i - 4];
      long r1 = a - b, r2 = a - 2 * b + c, r3 = a - 3 * b + 3 * c - d, r4 = a - 4 * b + 6 * c - 4 * d + e;
      e0 += Math.Abs(a);
      e1 += Math.Abs(r1);
      e2 += Math.Abs(r2);
      e3 += Math.Abs(r3);
      e4 += Math.Abs(r4);
    }
    var sums = new[] { e0, e1, e2, e3, e4 };
    var order = 0;
    for (var i = 1; i < 5; i++) if (sums[i] < sums[order]) order = i;
    return n > 4 ? order : 0;
  }

  static void FixedResidual(int[] x, int n, int order, int[] r)
  {
    for (var i = order; i < n; i++)
    {
      r[i] = order switch
      {
        0 => x[i],
        1 => x[i] - x[i - 1],
        2 => x[i] - 2 * x[i - 1] + x[i - 2],
        3 => x[i] - 3 * x[i - 1] + 3 * x[i - 2] - x[i - 3],
        _ => x[i] - 4 * x[i - 1] + 6 * x[i - 2] - 4 * x[i - 3] + x[i - 4],
      };
    }
  }

  // Fits a predictor to the block (Levinson-Durbin on the windowed autocorrelation),
  // picks its order by the bits it should save, and rounds its coefficients.
  (int Order, int[] Coefficients, int Shift)? Lpc(int[] x, int n, int bps)
  {
    // The window is worked out for a full block; a shorter last block uses its own.
    var w = window;
    if (n != BlockSize)
    {
      w = new double[n];
      Tukey(w, 0.5);
    }
    for (var i = 0; i < n; i++) windowed[i] = x[i] * w[i];

    var maxOrder = MaxLpcOrder;
    var autoc = new double[maxOrder + 1];
    for (var lag = 0; lag <= maxOrder; lag++)
    {
      double sum = 0;
      for (var i = lag; i < n; i++) sum += windowed[i] * windowed[i - lag];
      autoc[lag] = sum;
    }
    if (autoc[0] == 0) return null;

    // Levinson-Durbin, keeping the predictor and error for each order.
    var coefficients = new double[maxOrder][];
    var errors = new double[maxOrder];
    var lpc = new double[maxOrder];
    var err = autoc[0];
    var orders = maxOrder;
    for (var i = 0; i < maxOrder; i++)
    {
      var r = -autoc[i + 1];
      for (var j = 0; j < i; j++) r -= lpc[j] * autoc[i - j];
      r /= err;
      lpc[i] = r;
      int k;
      for (k = 0; k < i >> 1; k++)
      {
        var t = lpc[k];
        lpc[k] += r * lpc[i - 1 - k];
        lpc[i - 1 - k] += r * t;
      }
      if ((i & 1) != 0) lpc[k] += lpc[k] * r;
      err *= 1.0 - r * r;
      coefficients[i] = [.. lpc.Take(i + 1).Select(c => -c)];
      errors[i] = err;
      if (err <= 0)
      {
        orders = i + 1;
        break;
      }
    }

    // The order that should take the fewest bits.
    var bestOrder = 1;
    var bestBits = double.MaxValue;
    for (var o = 1; o <= orders; o++)
    {
      var e = errors[o - 1];
      var perSample = e > 0 ? Math.Max(0, 0.5 * Math.Log2(0.5 / n * e)) : 0;
      var total = perSample * (n - o) + o * (LpcPrecision + bps);
      if (total < bestBits)
      {
        bestBits = total;
        bestOrder = o;
      }
    }

    return Quantise(coefficients[bestOrder - 1]) is (int[] q, int shift) ? (bestOrder, q, shift) : null;
  }

  static (int[], int)? Quantise(double[] lp)
  {
    var max = lp.Max(Math.Abs);
    if (max <= 0 || double.IsNaN(max)) return null;
    var precision = LpcPrecision - 1;     // one bit for the sign
    var shift = precision - (Math.ILogB(max) + 1);
    if (shift < 0) return null;           // FLAC has no negative shifts
    shift = Math.Min(shift, 15);
    int qmax = (1 << precision) - 1, qmin = -(1 << precision);
    var q = new int[lp.Length];
    double error = 0;
    for (var i = 0; i < lp.Length; i++)
    {
      error += lp[i] * (1 << shift);
      var v = (int)Math.Clamp(Math.Round(error), qmin, qmax);
      error -= v;
      q[i] = v;
    }
    return (q, shift);
  }

  // False if the predictor goes so wrong that what's left won't fit.
  static bool LpcResidual(int[] x, int n, int[] q, int shift, int[] r)
  {
    var order = q.Length;
    for (var i = order; i < n; i++)
    {
      long sum = 0;
      for (var j = 0; j < order; j++) sum += (long)q[j] * x[i - 1 - j];
      var v = x[i] - (sum >> shift);
      if (v is > int.MaxValue / 2 or < int.MinValue / 2) return false;
      r[i] = (int)v;
    }
    return true;
  }

  // ---- Rice coding ----

  // The bits to Rice code residual[order..n], choosing how to split it into
  // partitions and each partition's parameter.
  long ResidualBits(int[] r, int n, int order, out int partitionOrder, out int[] parameters)
  {
    // The largest partition order that splits the block evenly with room for the
    // warm-up samples in the first partition.
    var maxOrder = 0;
    while (maxOrder < MaxPartitionOrder && n % (2 << maxOrder) == 0 && (n >> (maxOrder + 1)) > order) maxOrder++;

    var parts = 1 << maxOrder;
    var size = n >> maxOrder;
    for (var p = 0; p < parts; p++)
    {
      ulong sum = 0;
      var from = p == 0 ? order : p * size;
      var to = (p + 1) * size;
      for (var i = from; i < to; i++) sum += Fold(r[i]);
      sums[p] = sum;
    }

    long bestBits = long.MaxValue;
    partitionOrder = 0;
    parameters = [];
    for (var po = maxOrder; po >= 0; po--)
    {
      var count = 1 << po;
      var partSize = n >> po;
      long total = 2 + 4;
      var ks = new int[count];
      var wide = false;
      for (var p = 0; p < count; p++)
      {
        var samplesIn = p == 0 ? partSize - order : partSize;
        var (k, bits) = BestParameter(sums[p], samplesIn);
        ks[p] = k;
        wide |= k > 14;
        total += bits;
      }
      total += count * (wide ? 5 : 4);
      if (total < bestBits)
      {
        bestBits = total;
        partitionOrder = po;
        parameters = ks;
      }
      // Merge pairs of partitions for the next order down.
      for (var p = 0; p < count / 2; p++) sums[p] = sums[2 * p] + sums[2 * p + 1];
    }
    return bestBits;
  }

  static uint Fold(int v) => (uint)((v << 1) ^ (v >> 31));

  // Rice parameter for a partition, and roughly how many bits it takes.
  static (int, long) BestParameter(ulong sum, int count)
  {
    if (count == 0) return (0, 0);
    var mean = sum / (ulong)count;
    var k = mean == 0 ? 0 : Math.Min(30, 63 - System.Numerics.BitOperations.LeadingZeroCount(mean));
    long Cost(int kk) => (long)count * (kk + 1) + (long)(sum >> kk);
    var best = k;
    var bestCost = Cost(k);
    if (k > 0 && Cost(k - 1) < bestCost)
    {
      best = k - 1;
      bestCost = Cost(k - 1);
    }
    if (k < 30 && Cost(k + 1) < bestCost)
    {
      best = k + 1;
      bestCost = Cost(k + 1);
    }
    return (best, bestCost);
  }

  void WriteSubframe(BitWriter w, Choice c, int n)
  {
    var x = c.Samples;
    switch (c.Kind)
    {
      case Kind.Constant:
        w.Write(0, 8);
        w.WriteSigned(x[0], c.Bps);
        return;
      case Kind.Verbatim:
        w.Write(0b00000010, 8);
        for (var i = 0; i < n; i++) w.WriteSigned(x[i], c.Bps);
        return;
      case Kind.Fixed:
        w.Write((uint)(0b001000 | c.Order) << 1, 8);
        for (var i = 0; i < c.Order; i++) w.WriteSigned(x[i], c.Bps);
        FixedResidual(x, n, c.Order, bestResidual);
        break;
      default:
        w.Write((uint)(0b100000 | (c.Order - 1)) << 1, 8);
        for (var i = 0; i < c.Order; i++) w.WriteSigned(x[i], c.Bps);
        w.Write(LpcPrecision - 1, 4);
        w.WriteSigned(c.Shift, 5);
        foreach (var q in c.Coefficients!) w.WriteSigned(q, LpcPrecision);
        LpcResidual(x, n, c.Coefficients, c.Shift, bestResidual);
        break;
    }

    ResidualBits(bestResidual, n, c.Order, out var partitionOrder, out var ks);
    var wide = ks.Any(k => k > 14);
    w.Write(wide ? 1u : 0u, 2);
    w.Write((uint)partitionOrder, 4);
    var size = n >> partitionOrder;
    for (var p = 0; p < ks.Length; p++)
    {
      w.Write((uint)ks[p], wide ? 5 : 4);
      var from = p == 0 ? c.Order : p * size;
      var to = (p + 1) * size;
      for (var i = from; i < to; i++) w.WriteRice(Fold(bestResidual[i]), ks[p]);
    }
  }

  static void Tukey(double[] w, double p)
  {
    var n = w.Length;
    var edge = (int)(p / 2 * n);
    for (var i = 0; i < n; i++) w[i] = 1;
    if (edge < 1) return;
    for (var i = 0; i < edge; i++)
    {
      var v = 0.5 - 0.5 * Math.Cos(Math.PI * i / edge);
      w[i] = v;
      w[n - 1 - i] = v;
    }
  }

  // ---- Checksums ----

  static readonly byte[] Crc8Table = MakeCrc8();
  static readonly ushort[] Crc16Table = MakeCrc16();

  static byte[] MakeCrc8()
  {
    var t = new byte[256];
    for (var i = 0; i < 256; i++)
    {
      var c = i;
      for (var b = 0; b < 8; b++) c = (c & 0x80) != 0 ? (c << 1) ^ 0x07 : c << 1;
      t[i] = (byte)c;
    }
    return t;
  }

  static ushort[] MakeCrc16()
  {
    var t = new ushort[256];
    for (var i = 0; i < 256; i++)
    {
      var c = i << 8;
      for (var b = 0; b < 8; b++) c = (c & 0x8000) != 0 ? (c << 1) ^ 0x8005 : c << 1;
      t[i] = (ushort)c;
    }
    return t;
  }

  static uint Crc8(ReadOnlySpan<byte> data)
  {
    byte crc = 0;
    foreach (var b in data) crc = Crc8Table[crc ^ b];
    return crc;
  }

  static uint Crc16(ReadOnlySpan<byte> data)
  {
    ushort crc = 0;
    foreach (var b in data) crc = (ushort)((crc << 8) ^ Crc16Table[(crc >> 8) ^ b]);
    return crc;
  }

  // ---- Bits ----

  sealed class BitWriter
  {
    byte[] buffer = new byte[1 << 16];
    int length;
    ulong pending;
    int pendingBits;

    public ReadOnlySpan<byte> Bytes => buffer.AsSpan(0, length);

    public void Reset()
    {
      length = 0;
      pending = 0;
      pendingBits = 0;
    }

    // The low `count` bits of value (count up to 32).
    public void Write(uint value, int count)
    {
      if (count == 0) return;
      if (length + 8 > buffer.Length) Array.Resize(ref buffer, buffer.Length * 2);
      var mask = count == 32 ? uint.MaxValue : (1u << count) - 1;
      pending = (pending << count) | (value & mask);
      pendingBits += count;
      while (pendingBits >= 8)
      {
        pendingBits -= 8;
        buffer[length++] = (byte)(pending >> pendingBits);
      }
    }

    public void WriteSigned(int value, int count) => Write((uint)value, count);

    // q zero bits, a one, then the low k bits of u.
    public void WriteRice(uint u, int k)
    {
      var q = u >> k;
      var low = k == 0 ? 0 : u & ((1u << k) - 1);
      if (q + 1 + k <= 32)
      {
        Write((1u << k) | low, (int)q + 1 + k);
        return;
      }
      while (q >= 32)
      {
        Write(0, 32);
        q -= 32;
      }
      Write(1, (int)q + 1);
      Write(low, k);
    }

    public void AlignToByte()
    {
      if (pendingBits > 0) Write(0, 8 - pendingBits);
    }
  }
}
