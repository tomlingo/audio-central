// Changes (anything but reading) must come from Audio Central's own pages. Without
// this, a web page on another site could make the browser send requests that need
// no data (start a rip, eject, clear the cache, stop the host...) to this server.
// Browsers say where a request comes from (Sec-Fetch-Site, Origin); tools like curl
// send neither and are allowed.

namespace AudioCentral;

public static class Security
{
  public static bool IsAllowed(string method, string? fetchSite, string? origin, string? host)
  {
    if (HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method)) return true;
    if (!string.IsNullOrEmpty(fetchSite) && fetchSite != "same-origin" && fetchSite != "none") return false;
    if (!string.IsNullOrEmpty(origin) && origin != "null")
    {
      // An unreadable Origin counts as another website.
      var originHost = Uri.TryCreate(origin, UriKind.Absolute, out var uri) ? uri.Authority : "";
      if (!string.Equals(originHost, host, StringComparison.OrdinalIgnoreCase)) return false;
    }
    return true;
  }

  public static async Task SameOriginOnly(HttpContext context, Func<Task> next)
  {
    var r = context.Request;
    if (!IsAllowed(r.Method, r.Headers["Sec-Fetch-Site"], r.Headers.Origin, r.Headers.Host))
    {
      context.Response.StatusCode = 403;
      await context.Response.WriteAsJsonAsync(new { error = "Requests from other websites are not allowed" }, Json.Options);
      return;
    }
    await next();
  }
}
