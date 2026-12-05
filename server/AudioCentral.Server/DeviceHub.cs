// Keeps track of open Audio Central pages ("devices") so one can control another.
//
// Each page holds an event stream open (Server-Sent Events). The server pushes the
// device list, playback state of every device, and commands meant for that page.
// Pages send commands and their own state back with ordinary POST requests.

using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using System.Threading.Channels;
using Microsoft.AspNetCore.Http.Features;

namespace AudioCentral;

public sealed partial class DeviceHub
{
  [GeneratedRegex(@"^[\w-]{6,64}$")]
  private static partial Regex IdPattern();

  static readonly string[] Kinds = ["phone", "tablet", "computer"];

  // One open event stream. Messages queue here and are written in order by the
  // request that holds the stream open, so broadcasts never write at the same time.
  sealed class Stream
  {
    public readonly Channel<string> Messages = Channel.CreateUnbounded<string>(new() { SingleReader = true });
  }

  sealed class Device(string id)
  {
    public string Id { get; } = id;
    public string Name { get; set; } = "";
    public string Kind { get; set; } = "computer";
    public HashSet<Stream> Streams { get; } = [];
    public JsonNode? State { get; set; }
  }

  readonly Lock gate = new();
  readonly Dictionary<string, Device> devices = [];

  public TimeSpan KeepAliveEvery { get; init; } = TimeSpan.FromSeconds(25);

  static string Message(string eventName, object? data) =>
    $"event: {eventName}\ndata: {JsonSerializer.Serialize(data, Json.Options)}\n\n";

  public object List()
  {
    lock (gate) return ListLocked();
  }

  List<object> ListLocked() => devices.Values.Select(d => (object)new { id = d.Id, name = d.Name, kind = d.Kind }).ToList();

  void BroadcastLocked(string eventName, object? data)
  {
    var message = Message(eventName, data);
    foreach (var stream in devices.Values.SelectMany(d => d.Streams)) stream.Messages.Writer.TryWrite(message);
  }

  public void Broadcast(string eventName, object? data)
  {
    lock (gate) BroadcastLocked(eventName, data);
  }

  // GET /api/events?id=...&name=...&kind=phone|tablet|computer
  public async Task Connect(HttpContext context)
  {
    var query = context.Request.Query;
    var id = IdPattern().IsMatch(query["id"].ToString()) ? query["id"].ToString() : Guid.NewGuid().ToString();
    var name = CleanName(query["name"].ToString()) is { Length: > 0 } given ? given : "Unnamed device";
    var kind = Kinds.Contains(query["kind"].ToString()) ? query["kind"].ToString() : "computer";

    var response = context.Response;
    response.Headers.ContentType = "text/event-stream";
    response.Headers.CacheControl = "no-cache";
    response.Headers.Connection = "keep-alive";
    context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
    await response.Body.FlushAsync(context.RequestAborted);

    var stream = new Stream();
    Device device;
    lock (gate)
    {
      if (!devices.TryGetValue(id, out device!))
      {
        device = new Device(id);
        devices[id] = device;
      }
      device.Name = name;
      device.Kind = kind;
      device.Streams.Add(stream);

      stream.Messages.Writer.TryWrite(Message("hello", new { id }));
      BroadcastLocked("devices", ListLocked());
      foreach (var other in devices.Values.Where(d => d.State is not null))
      {
        stream.Messages.Writer.TryWrite(Message("state", new { id = other.Id, state = other.State }));
      }
    }

    // Keep the connection from being closed as idle.
    using var keepAlive = new Timer(_ => stream.Messages.Writer.TryWrite(": keep-alive\n\n"), null, KeepAliveEvery, KeepAliveEvery);
    try
    {
      await foreach (var message in stream.Messages.Reader.ReadAllAsync(context.RequestAborted))
      {
        await response.WriteAsync(message, context.RequestAborted);
        await response.Body.FlushAsync(context.RequestAborted);
      }
    }
    catch (Exception e) when (e is OperationCanceledException or IOException)
    {
      // The page closed or went away.
    }
    finally
    {
      lock (gate)
      {
        device.Streams.Remove(stream);
        if (device.Streams.Count == 0 && devices.GetValueOrDefault(id) == device)
        {
          devices.Remove(id);
          BroadcastLocked("devices", ListLocked());
        }
      }
    }
  }

  // POST /api/devices/:id/command  { action, ...args }
  public bool Command(string id, JsonNode? command)
  {
    lock (gate)
    {
      if (!devices.TryGetValue(id, out var device)) return false;
      var message = Message("command", command);
      foreach (var stream in device.Streams) stream.Messages.Writer.TryWrite(message);
      return true;
    }
  }

  // POST /api/devices/:id/state  { state }
  public bool SetState(string id, JsonNode? state)
  {
    lock (gate)
    {
      if (!devices.TryGetValue(id, out var device)) return false;
      device.State = state?.DeepClone();
      BroadcastLocked("state", new { id, state = device.State });
      return true;
    }
  }

  // POST /api/devices/:id/name  { name }
  public bool Rename(string id, JsonNode? name)
  {
    var clean = CleanName(name.Text());
    lock (gate)
    {
      if (!devices.TryGetValue(id, out var device) || clean.Length == 0) return false;
      device.Name = clean;
      BroadcastLocked("devices", ListLocked());
      return true;
    }
  }

  // Every open stream is told to finish, so the server can stop.
  public void CloseAll()
  {
    lock (gate)
    {
      foreach (var stream in devices.Values.SelectMany(d => d.Streams)) stream.Messages.Writer.TryComplete();
    }
  }

  static string CleanName(string? name)
  {
    var clean = Regex.Replace(name ?? "", @"[\u0000-\u001f]", "").Trim();
    return clean.Length > 40 ? clean[..40] : clean;
  }
}
