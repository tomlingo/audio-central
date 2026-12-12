// Playlists, collections, favourites and plays, and backups of them all.

using System.Text.Json.Nodes;
using AudioCentral.Stores;

namespace AudioCentral.Tests;

public class PlaylistTests
{
  static JsonNode Tracks(params string[] paths) =>
    new JsonArray(paths.Select(p => (JsonNode)new JsonObject { ["path"] = p, ["title"] = p }).ToArray());

  [Fact]
  public async Task PlaylistsAreCreatedListedByNameAndSavedOneFileEach()
  {
    using var dir = new TempDir();
    var lists = new Playlists(dir.Path);
    var b = await lists.Create("  Bravo   mix ", Tracks("a.mp3"));
    await lists.Create("alpha", null);
    Assert.Matches("^[0-9a-f]{12}$", b.Id);
    Assert.Equal("Bravo mix", b.Name);
    Assert.Equal(["alpha", "Bravo mix"], (await lists.List()).Select(p => p.Name));
    Assert.True(File.Exists(dir[$"{b.Id}.json"]));
    Assert.Contains("\"tracks\": [", File.ReadAllText(dir[$"{b.Id}.json"]));
  }

  [Fact]
  public async Task SongsOutsideTheMusicFolderAreLeftOut()
  {
    using var dir = new TempDir();
    var list = await new Playlists(dir.Path).Create("x", Tracks("ok.mp3", @"..\secret.mp3", @"C:\abs.mp3", ""));
    Assert.Equal(["ok.mp3"], list.Tracks.Select(t => t.Path));
  }

  [Fact]
  public async Task AddingSkipsSongsAlreadyThere()
  {
    using var dir = new TempDir();
    var lists = new Playlists(dir.Path);
    var list = await lists.Create("x", Tracks("a.mp3"));
    var result = JsonSerializer(await lists.AddTracks(list.Id, Tracks("a.mp3", "b.mp3", "b.mp3")));
    Assert.Equal(1, (int)result["added"]!);
    Assert.Equal(["a.mp3", "b.mp3"], (await lists.List())[0].Tracks.Select(t => t.Path));
  }

  [Fact]
  public async Task RenamingReorderingAndRemoving()
  {
    using var dir = new TempDir();
    var lists = new Playlists(dir.Path);
    var list = await lists.Create("x", Tracks("a.mp3", "b.mp3"));
    var changed = await lists.Update(list.Id, new JsonObject { ["name"] = "y", ["tracks"] = Tracks("b.mp3") });
    Assert.Equal("y", changed.Name);
    Assert.Equal(["b.mp3"], changed.Tracks.Select(t => t.Path));
    await Assert.ThrowsAsync<ProblemException>(() => lists.Update(list.Id, new JsonObject { ["name"] = " " }));
    await lists.Remove(list.Id);
    Assert.Empty(await lists.List());
    var missing = await Assert.ThrowsAsync<ProblemException>(() => lists.Remove(list.Id));
    Assert.Equal(404, missing.Status);
    Assert.Equal(404, (await Assert.ThrowsAsync<ProblemException>(() => lists.Remove("../../x"))).Status);
  }

  [Fact]
  public async Task RenamedSongsArePointedAtTheirNewPaths()
  {
    using var dir = new TempDir();
    var lists = new Playlists(dir.Path);
    await lists.Create("x", Tracks(@"Old\a.mp3", "b.mp3"));
    var moves = new Dictionary<string, PlaylistTrack> { [@"Old\a.mp3"] = new() { Path = @"New\a.mp3", Title = "A" } };
    Assert.Equal(1, await lists.RenamePaths(moves));
    Assert.Equal([@"New\a.mp3", "b.mp3"], (await lists.List())[0].Tracks.Select(t => t.Path));
  }

  [Fact]
  public async Task ReplacingAllKeepsIdsAndRemovesTheRest()
  {
    using var dir = new TempDir();
    var lists = new Playlists(dir.Path);
    var old = await lists.Create("old", null);
    var count = await lists.ReplaceAll(JsonNode.Parse("""
      [{ "id": "0123456789ab", "name": "kept", "created": "2020-01-01T00:00:00.000Z", "tracks": [{ "path": "a.mp3" }] },
       { "id": "bad", "name": "new id" }, { "name": "" }]
      """));
    Assert.Equal(2, count);
    var all = await lists.List();
    Assert.Equal(["kept", "new id"], all.Select(p => p.Name));
    Assert.Equal("0123456789ab", all[0].Id);
    Assert.Equal("2020-01-01T00:00:00.000Z", all[0].Created);
    Assert.DoesNotContain(all, p => p.Id == old.Id);
  }

  static JsonNode JsonSerializer(object value) => System.Text.Json.JsonSerializer.SerializeToNode(value, Json.Options)!;
}

public class CollectionTests
{
  [Fact]
  public async Task CollectionsHaveUniqueNamesAndHoldAlbumsOnce()
  {
    using var dir = new TempDir();
    var collections = new Collections(dir.Path);
    var c = await collections.Create("Road trip", new JsonArray("A", "A", "B"));
    Assert.Equal(["A", "B"], c.Albums);
    var same = await Assert.ThrowsAsync<ProblemException>(() => collections.Create("road TRIP", null));
    Assert.Equal("There's already a collection called Road trip", same.Message);
    await Assert.ThrowsAsync<ProblemException>(() => collections.Create("x", new JsonArray(@"..\up")));

    await collections.SetAlbum(c.Id, "C", true);
    await collections.SetAlbum(c.Id, "A", false);
    Assert.Equal(["B", "C"], collections.All()[0].Albums);

    // Saved, and read back by a new store.
    Assert.Equal(["B", "C"], new Collections(dir.Path).All()[0].Albums);
  }

  [Fact]
  public async Task RenamedAlbumsStayInTheirCollections()
  {
    using var dir = new TempDir();
    var collections = new Collections(dir.Path);
    var c = await collections.Create("x", new JsonArray("Old", "Other"));
    Assert.True(await collections.MoveAlbum("Old", "New"));
    Assert.False(await collections.MoveAlbum("Missing", "Elsewhere"));
    Assert.Equal(["New", "Other"], collections.All()[0].Albums);
    await collections.Rename(c.Id, "y");
    await collections.Remove(c.Id);
    Assert.Empty(collections.All());
    Assert.Equal(404, (await Assert.ThrowsAsync<ProblemException>(() => collections.Remove(c.Id))).Status);
  }

  [Fact]
  public void TidyingLeavesOutWhatIsntACollection()
  {
    var tidy = Collections.Tidy(JsonNode.Parse("""
      [{ "id": "0123456789ab", "name": "ok", "albums": ["a", 3, "a"] }, { "id": "nope", "name": "x" }, 5]
      """));
    Assert.Single(tidy);
    Assert.Equal(["a"], tidy[0].Albums);
  }
}

public class ActivityTests
{
  [Fact]
  public async Task FavouritesAreNewestFirstAndPlaysAreCounted()
  {
    using var dir = new TempDir();
    var activity = new Activity(dir.Path);
    await activity.SetFavourite("album:A", true);
    await activity.SetFavourite("playlist:0123456789ab", true);
    await activity.SetFavourite("album:A", true);
    Assert.Equal(["album:A", "playlist:0123456789ab"], activity.State().Favourites);
    await activity.SetFavourite("album:A", false);
    Assert.Equal(["playlist:0123456789ab"], activity.State().Favourites);

    await activity.Play("album:A", 1000);
    await activity.Play("album:A", 2000);
    Assert.Equal(new Played(2000, 2), activity.State().Played["album:A"]);
    await Assert.ThrowsAsync<ProblemException>(() => activity.Play("song:x"));

    // Saved, and read back by a new store.
    Assert.Equal(2, new Activity(dir.Path).State().Played["album:A"].Count);
  }

  [Fact]
  public async Task RenamedAlbumsKeepTheirHistoryAndDeletedPlaylistsAreForgotten()
  {
    using var dir = new TempDir();
    var activity = new Activity(dir.Path);
    await activity.SetFavourite("album:Old", true);
    await activity.Play("album:Old", 5);
    await activity.Play("playlist:0123456789ab", 5);
    await activity.MoveAlbum("Old", "New");
    Assert.Equal(["album:New"], activity.State().Favourites);
    Assert.True(activity.State().Played.ContainsKey("album:New"));
    await activity.Forget("playlist:0123456789ab");
    Assert.False(activity.State().Played.ContainsKey("playlist:0123456789ab"));
  }

  [Fact]
  public void FilesWrittenByTheNodeServerAreRead()
  {
    using var dir = new TempDir();
    File.WriteAllText(dir["activity.json"], """
      { "favourites": ["album:Band - Album", "nonsense"], "played": { "album:Band - Album": { "at": 1733300000123, "count": 4 }, "bad": { "at": 1, "count": 1 } } }
      """);
    var state = new Activity(dir.Path).State();
    Assert.Equal(["album:Band - Album"], state.Favourites);
    Assert.Equal(new Played(1733300000123, 4), Assert.Single(state.Played).Value);
  }
}

public class StorageBinTests
{
  [Fact]
  public async Task AlbumsGoInAndOutAndAreRemembered()
  {
    using var dir = new TempDir();
    var bin = new StorageBin(dir.Path);
    Assert.Empty(bin.All());
    await bin.Set("A", true);
    await bin.Set("B", true);
    await bin.Set("A", true);   // already in
    Assert.Equal(["B", "A"], bin.All());
    await bin.Set("B", false);
    await bin.Set("B", false);   // already out
    Assert.Equal(["A"], new StorageBin(dir.Path).All());
    foreach (var bad in new[] { "", @"..\up", @"C:\Music" })
    {
      await Assert.ThrowsAsync<ProblemException>(() => bin.Set(bad, true));
    }
  }

  [Fact]
  public async Task RenamedAlbumsStayInTheBin()
  {
    using var dir = new TempDir();
    var bin = new StorageBin(dir.Path);
    await bin.Set("Old", true);
    Assert.True(await bin.MoveAlbum("Old", "New"));
    Assert.False(await bin.MoveAlbum("Missing", "Elsewhere"));
    Assert.Equal(["New"], new StorageBin(dir.Path).All());
  }

  [Fact]
  public void TidyingLeavesOutWhatIsntAnAlbum() =>
    Assert.Equal(["A"], StorageBin.Tidy(JsonNode.Parse("""["A", "A", 3, null, "", "../up"]""")));
}

public class BackupTests
{
  sealed class Setup : IDisposable
  {
    public readonly TempDir Dir = new();
    public readonly Playlists Playlists;
    public readonly Collections Collections;
    public readonly Activity Activity;
    public readonly StorageBin StorageBin;
    public readonly Settings Settings;
    public DateTime Now = new(2026, 11, 29, 14, 30, 5);
    public readonly Backups Backups;

    public Setup()
    {
      Playlists = new Playlists(Dir["data", "playlists"]);
      Collections = new Collections(Dir["data"]);
      Activity = new Activity(Dir["data"]);
      StorageBin = new StorageBin(Dir["data"]);
      Settings = new Settings(Dir["settings.json"]);
      Backups = new Backups(Dir["data", "backups"], Playlists, Collections, Activity, StorageBin, Settings, keep: 2, now: () => Now);
    }

    public void Dispose() => Dir.Dispose();
  }

  [Fact]
  public async Task ABackupHoldsEverythingAndRestoresIt()
  {
    using var s = new Setup();
    await s.Playlists.Create("Mix", new JsonArray(new JsonObject { ["path"] = "a.mp3" }));
    await s.Collections.Create("Road trip", new JsonArray("A"));
    await s.Activity.SetFavourite("album:A", true);
    await s.StorageBin.Set("B", true);
    await s.Settings.Set("cdFormat", "flac");
    await s.Settings.Set("musicDir", @"D:\Music");
    var backup = await s.Backups.Snapshot();
    Assert.Equal("Audio Central", backup["app"].Str());
    Assert.Equal("flac", backup["settings"]!["cdFormat"].Str());
    Assert.Null(backup["settings"]!["musicDir"]);   // the music folder belongs to the computer

    // Everything changes, then the backup is restored.
    foreach (var p in await s.Playlists.List()) await s.Playlists.Remove(p.Id);
    await s.Playlists.Create("Other", null);
    await s.Collections.ReplaceAll(new JsonArray());
    await s.Activity.Replace(new JsonObject());
    await s.StorageBin.ReplaceAll(new JsonArray("C"));
    await s.Settings.Set("cdFormat", "mp3");

    var restored = Json(await s.Backups.Restore(JsonNode.Parse(backup.ToJsonString())));
    Assert.Equal(1, (int)restored["playlists"]!);
    Assert.Equal(1, (int)restored["collections"]!);
    Assert.Equal(1, (int)restored["favourites"]!);
    Assert.Equal("audio-central-2026-11-29-143005-before-restore.json", restored["savedBefore"].Str());
    Assert.Equal(["Mix"], (await s.Playlists.List()).Select(p => p.Name));
    Assert.Equal("flac", s.Settings.GetString("cdFormat"));
    Assert.Equal(["B"], s.StorageBin.All());

    // How things were before is kept, and can be read back.
    var before = await s.Backups.Read("audio-central-2026-11-29-143005-before-restore.json");
    Assert.Equal("Other", before["playlists"]![0]!["name"].Str());
  }

  [Fact]
  public async Task ABackupFromBeforeTheStorageBinLeavesItAsItIs()
  {
    using var s = new Setup();
    var older = await s.Backups.Snapshot();
    older.Remove("storage");
    await s.StorageBin.Set("A", true);
    await s.Backups.Restore(older);
    Assert.Equal(["A"], s.StorageBin.All());
  }

  [Fact]
  public async Task OnlyAudioCentralBackupsFromThisVersionAreRestored()
  {
    using var s = new Setup();
    await Assert.ThrowsAsync<ProblemException>(() => s.Backups.Restore(JsonNode.Parse("""{ "app": "Other" }""")));
    var newer = await Assert.ThrowsAsync<ProblemException>(() =>
      s.Backups.Restore(JsonNode.Parse("""{ "app": "Audio Central", "format": 2 }""")));
    Assert.Contains("newer", newer.Message);
    await Assert.ThrowsAsync<ProblemException>(() =>
      s.Backups.Restore(JsonNode.Parse("""{ "app": "Audio Central", "format": 1, "playlists": [] }""")));
    Assert.Equal(404, (await Assert.ThrowsAsync<ProblemException>(() => s.Backups.Read(@"..\settings.json"))).Status);
    Assert.Empty(s.Backups.List());   // nothing saved before a refused restore
  }

  [Fact]
  public async Task OneBackupADayAndOnlyTheNewestAreKept()
  {
    using var s = new Setup();
    Assert.Equal("audio-central-2026-11-29.json", await s.Backups.SaveDaily());
    Assert.Null(await s.Backups.SaveDaily());
    s.Now = s.Now.AddDays(1);
    await s.Backups.SaveDaily();
    s.Now = s.Now.AddDays(1);
    await s.Backups.SaveDaily();
    Assert.Equal(["audio-central-2026-11-30.json", "audio-central-2026-12-01.json"],
      s.Backups.List().Select(b => b.Name).Order());
  }

  static JsonNode Json(object value) => System.Text.Json.JsonSerializer.SerializeToNode(value, AudioCentral.Json.Options)!;
}
