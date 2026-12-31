package com.lumu.web.service;

import com.lumu.web.model.LumuModels.ArtistDto;
import com.lumu.web.model.LumuModels.LibraryStateDto;
import com.lumu.web.model.LumuModels.PlaylistDto;
import com.lumu.web.model.LumuModels.ReleaseDto;
import com.lumu.web.model.LumuModels.TrackDto;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Service
public class LibraryStorageService {

    private final Path dataDir;
    private final Path stateFile;
    private final Path downloadsDir;
    private final YouTubeService youTubeService;

    private final Map<String, TrackDto> favorites = new LinkedHashMap<>();
    private final Map<String, PlaylistDto> playlists = new LinkedHashMap<>();
    private final Map<String, ArtistDto> favoriteArtists = new LinkedHashMap<>();
    private final Map<String, ReleaseDto> favoriteAlbums = new LinkedHashMap<>();
    private final Map<String, TrackDto> downloads = new LinkedHashMap<>();
    private final Map<String, String> downloadPaths = new LinkedHashMap<>();
    private final List<TrackDto> recentlyPlayed = new ArrayList<>();

    public LibraryStorageService(
            @Value("${lumu.data-dir:./lumu-data}") String dataDirPath,
            YouTubeService youTubeService
    ) {
        this.youTubeService = youTubeService;
        this.dataDir = Path.of(dataDirPath);
        this.stateFile = this.dataDir.resolve("library.json");
        this.downloadsDir = this.dataDir.resolve("downloads");
        initAndLoad();
    }

    private synchronized void initAndLoad() {
        try {
            Files.createDirectories(downloadsDir);
            if (!Files.exists(stateFile)) return;
            String raw = Files.readString(stateFile, StandardCharsets.UTF_8);
            if (raw.isBlank()) return;
            JSONObject root = new JSONObject(raw);

            JSONArray favArr = root.optJSONArray("favorites");
            if (favArr != null) {
                for (int i = 0; i < favArr.length(); i++) {
                    TrackDto t = trackFromJson(favArr.getJSONObject(i));
                    favorites.put(t.url(), t);
                }
            }

            JSONArray plArr = root.optJSONArray("playlists");
            if (plArr != null) {
                for (int i = 0; i < plArr.length(); i++) {
                    JSONObject obj = plArr.getJSONObject(i);
                    List<TrackDto> tracks = new ArrayList<>();
                    JSONArray tArr = obj.optJSONArray("tracks");
                    if (tArr != null) {
                        for (int j = 0; j < tArr.length(); j++) {
                            tracks.add(trackFromJson(tArr.getJSONObject(j)));
                        }
                    }
                    PlaylistDto pl = new PlaylistDto(
                            obj.getString("id"),
                            obj.getString("name"),
                            obj.optBoolean("online", true),
                            obj.optLong("createdAt", System.currentTimeMillis()),
                            tracks
                    );
                    playlists.put(pl.id(), pl);
                }
            }

            JSONArray artArr = root.optJSONArray("favoriteArtists");
            if (artArr != null) {
                for (int i = 0; i < artArr.length(); i++) {
                    JSONObject o = artArr.getJSONObject(i);
                    ArtistDto a = new ArtistDto(
                            o.getString("channelUrl"),
                            o.getString("name"),
                            o.optString("avatarUrl", null)
                    );
                    favoriteArtists.put(a.channelUrl(), a);
                }
            }

            JSONArray albArr = root.optJSONArray("favoriteAlbums");
            if (albArr != null) {
                for (int i = 0; i < albArr.length(); i++) {
                    JSONObject o = albArr.getJSONObject(i);
                    ReleaseDto r = new ReleaseDto(
                            o.getString("url"),
                            o.getString("title"),
                            o.getString("artistName"),
                            o.optString("thumbnailUrl", null),
                            o.optLong("streamCount", 0L)
                    );
                    favoriteAlbums.put(r.url(), r);
                }
            }

            JSONArray dlArr = root.optJSONArray("downloads");
            if (dlArr != null) {
                for (int i = 0; i < dlArr.length(); i++) {
                    JSONObject o = dlArr.getJSONObject(i);
                    String filePath = o.optString("filePath", "");
                    if (!filePath.isBlank() && new File(filePath).exists()) {
                        TrackDto t = trackFromJson(o.getJSONObject("track"));
                        downloads.put(t.url(), t);
                        downloadPaths.put(t.url(), filePath);
                    }
                }
            }

            JSONArray recArr = root.optJSONArray("recentlyPlayed");
            if (recArr != null) {
                for (int i = 0; i < recArr.length(); i++) {
                    recentlyPlayed.add(trackFromJson(recArr.getJSONObject(i)));
                }
            }
        } catch (Exception ignored) {
        }
    }

    private synchronized void persist() {
        try {
            Files.createDirectories(dataDir);
            JSONObject root = new JSONObject();

            JSONArray favArr = new JSONArray();
            favorites.values().forEach(t -> favArr.put(trackToJson(t)));
            root.put("favorites", favArr);

            JSONArray plArr = new JSONArray();
            for (PlaylistDto pl : playlists.values()) {
                JSONObject obj = new JSONObject();
                obj.put("id", pl.id());
                obj.put("name", pl.name());
                obj.put("online", pl.online());
                obj.put("createdAt", pl.createdAt());
                JSONArray tArr = new JSONArray();
                pl.tracks().forEach(t -> tArr.put(trackToJson(t)));
                obj.put("tracks", tArr);
                plArr.put(obj);
            }
            root.put("playlists", plArr);

            JSONArray artArr = new JSONArray();
            for (ArtistDto a : favoriteArtists.values()) {
                JSONObject o = new JSONObject();
                o.put("channelUrl", a.channelUrl());
                o.put("name", a.name());
                o.put("avatarUrl", a.avatarUrl());
                artArr.put(o);
            }
            root.put("favoriteArtists", artArr);

            JSONArray albArr = new JSONArray();
            for (ReleaseDto r : favoriteAlbums.values()) {
                JSONObject o = new JSONObject();
                o.put("url", r.url());
                o.put("title", r.title());
                o.put("artistName", r.artistName());
                o.put("thumbnailUrl", r.thumbnailUrl());
                o.put("streamCount", r.streamCount());
                albArr.put(o);
            }
            root.put("favoriteAlbums", albArr);

            JSONArray dlArr = new JSONArray();
            for (Map.Entry<String, TrackDto> entry : downloads.entrySet()) {
                JSONObject o = new JSONObject();
                o.put("track", trackToJson(entry.getValue()));
                o.put("filePath", downloadPaths.getOrDefault(entry.getKey(), ""));
                dlArr.put(o);
            }
            root.put("downloads", dlArr);

            JSONArray recArr = new JSONArray();
            recentlyPlayed.forEach(t -> recArr.put(trackToJson(t)));
            root.put("recentlyPlayed", recArr);

            Files.writeString(stateFile, root.toString(2), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
        }
    }

    public synchronized LibraryStateDto getState() {
        List<TrackDto> favList = favorites.values().stream().map(this::enrichTrack).toList();
        List<TrackDto> dlList = downloads.values().stream().map(this::enrichTrack).toList();
        List<TrackDto> recList = recentlyPlayed.stream().map(this::enrichTrack).toList();
        List<PlaylistDto> plList = playlists.values().stream()
                .map(p -> new PlaylistDto(
                        p.id(),
                        p.name(),
                        p.online(),
                        p.createdAt(),
                        p.tracks().stream().map(this::enrichTrack).toList()
                ))
                .toList();

        return new LibraryStateDto(
                favList,
                plList,
                new ArrayList<>(favoriteArtists.values()),
                new ArrayList<>(favoriteAlbums.values()),
                dlList,
                recList
        );
    }

    public synchronized TrackDto enrichTrack(TrackDto track) {
        boolean isFav = favorites.containsKey(track.url());
        boolean isDl = downloads.containsKey(track.url());
        return new TrackDto(
                track.id(),
                track.url(),
                track.title(),
                track.artist(),
                track.album(),
                track.durationMs(),
                track.extension(),
                track.thumbnailUrl(),
                track.online(),
                isFav,
                isDl
        );
    }

    public synchronized boolean toggleFavorite(TrackDto track) {
        if (favorites.containsKey(track.url())) {
            favorites.remove(track.url());
            persist();
            return false;
        }
        favorites.put(track.url(), enrichTrack(track));
        persist();
        return true;
    }

    public synchronized void recordPlayed(TrackDto track) {
        recentlyPlayed.removeIf(t -> t.url().equals(track.url()));
        recentlyPlayed.add(0, enrichTrack(track));
        while (recentlyPlayed.size() > 15) {
            recentlyPlayed.remove(recentlyPlayed.size() - 1);
        }
        persist();
    }

    public synchronized PlaylistDto createPlaylist(String name) {
        String clean = (name == null || name.isBlank()) ? "Nueva playlist" : name.trim();
        PlaylistDto pl = new PlaylistDto(
                UUID.randomUUID().toString(),
                clean,
                true,
                System.currentTimeMillis(),
                new ArrayList<>()
        );
        playlists.put(pl.id(), pl);
        persist();
        return pl;
    }

    public synchronized void deletePlaylist(String playlistId) {
        playlists.remove(playlistId);
        persist();
    }

    public synchronized PlaylistDto addTrackToPlaylist(String playlistId, TrackDto track) {
        PlaylistDto existing = playlists.get(playlistId);
        if (existing == null) return null;
        List<TrackDto> updated = new ArrayList<>(existing.tracks());
        boolean already = updated.stream().anyMatch(t -> t.url().equals(track.url()));
        if (!already) {
            updated.add(enrichTrack(track));
        }
        PlaylistDto pl = new PlaylistDto(existing.id(), existing.name(), existing.online(), existing.createdAt(), updated);
        playlists.put(pl.id(), pl);
        persist();
        return pl;
    }

    public synchronized PlaylistDto removeTrackFromPlaylist(String playlistId, String trackUrl) {
        PlaylistDto existing = playlists.get(playlistId);
        if (existing == null) return null;
        List<TrackDto> updated = existing.tracks().stream()
                .filter(t -> !t.url().equals(trackUrl))
                .toList();
        PlaylistDto pl = new PlaylistDto(existing.id(), existing.name(), existing.online(), existing.createdAt(), updated);
        playlists.put(pl.id(), pl);
        persist();
        return pl;
    }

    public synchronized boolean toggleFavoriteArtist(ArtistDto artist) {
        if (favoriteArtists.containsKey(artist.channelUrl())) {
            favoriteArtists.remove(artist.channelUrl());
            persist();
            return false;
        }
        favoriteArtists.put(artist.channelUrl(), artist);
        persist();
        return true;
    }

    public synchronized boolean toggleFavoriteAlbum(ReleaseDto album) {
        if (favoriteAlbums.containsKey(album.url())) {
            favoriteAlbums.remove(album.url());
            persist();
            return false;
        }
        favoriteAlbums.put(album.url(), album);
        persist();
        return true;
    }

    public synchronized File getDownloadedFile(String url) {
        String path = downloadPaths.get(url);
        if (path == null || path.isBlank()) return null;
        File f = new File(path);
        return f.exists() ? f : null;
    }

    public TrackDto downloadTrack(TrackDto track) throws Exception {
        File existing = getDownloadedFile(track.url());
        if (existing != null) {
            return enrichTrack(track);
        }

        YouTubeService.ResolvedAudio resolved = youTubeService.resolveAudioStream(track.url());
        String safeName = "track_" + Integer.toUnsignedString(track.url().hashCode()) + ".m4a";
        File temp = downloadsDir.resolve(safeName + ".part").toFile();
        File target = downloadsDir.resolve(safeName).toFile();

        Request req = new Request.Builder()
                .url(resolved.streamUrl())
                .header("User-Agent", "Mozilla/5.0")
                .get()
                .build();

        try (Response resp = youTubeService.getHttpClient().newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) {
                throw new IOException("Error HTTP " + resp.code() + " al descargar");
            }
            try (InputStream in = resp.body().byteStream();
                 FileOutputStream out = new FileOutputStream(temp)) {
                byte[] buf = new byte[8192];
                int read;
                while ((read = in.read(buf)) != -1) {
                    out.write(buf, 0, read);
                }
            }
        } catch (Exception e) {
            if (temp.exists()) temp.delete();
            throw e;
        }

        if (target.exists()) target.delete();
        if (!temp.renameTo(target)) {
            Files.copy(temp.toPath(), target.toPath());
            temp.delete();
        }

        synchronized (this) {
            downloads.put(track.url(), track);
            downloadPaths.put(track.url(), target.getAbsolutePath());
            persist();
            return enrichTrack(track);
        }
    }

    public synchronized void deleteDownload(String url) {
        String path = downloadPaths.remove(url);
        downloads.remove(url);
        if (path != null) {
            File f = new File(path);
            if (f.exists()) f.delete();
        }
        persist();
    }

    private static JSONObject trackToJson(TrackDto t) {
        JSONObject o = new JSONObject();
        o.put("id", t.id());
        o.put("url", t.url());
        o.put("title", t.title());
        o.put("artist", t.artist());
        o.put("album", t.album());
        o.put("durationMs", t.durationMs());
        o.put("extension", t.extension());
        o.put("thumbnailUrl", t.thumbnailUrl());
        o.put("online", t.online());
        o.put("favorite", t.favorite());
        o.put("downloaded", t.downloaded());
        return o;
    }

    private static TrackDto trackFromJson(JSONObject o) {
        return new TrackDto(
                o.optString("id", ""),
                o.optString("url", ""),
                o.optString("title", "Sin título"),
                o.optString("artist", "YouTube"),
                o.optString("album", "YouTube"),
                o.optLong("durationMs", 0L),
                o.optString("extension", "yt"),
                o.optString("thumbnailUrl", null),
                o.optBoolean("online", true),
                o.optBoolean("favorite", false),
                o.optBoolean("downloaded", false)
        );
    }
}
