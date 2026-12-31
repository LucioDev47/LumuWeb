package com.lumu.web.controller;

import com.lumu.web.model.LumuModels.ArtistDto;
import com.lumu.web.model.LumuModels.ArtistProfileDto;
import com.lumu.web.model.LumuModels.LibraryStateDto;
import com.lumu.web.model.LumuModels.LyricsResponseDto;
import com.lumu.web.model.LumuModels.PlaylistDto;
import com.lumu.web.model.LumuModels.ReleaseDto;
import com.lumu.web.model.LumuModels.SearchResponseDto;
import com.lumu.web.model.LumuModels.TrackDto;
import com.lumu.web.service.LibraryStorageService;
import com.lumu.web.service.LyricsService;
import com.lumu.web.service.YouTubeService;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import okhttp3.Request;
import okhttp3.Response;
import org.springframework.core.io.FileSystemResource;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api")
public class LumuApiController {

    private final YouTubeService youTubeService;
    private final LyricsService lyricsService;
    private final LibraryStorageService storageService;

    public LumuApiController(
            YouTubeService youTubeService,
            LyricsService lyricsService,
            LibraryStorageService storageService
    ) {
        this.youTubeService = youTubeService;
        this.lyricsService = lyricsService;
        this.storageService = storageService;
    }

    @GetMapping("/search")
    public ResponseEntity<?> search(@RequestParam("q") String query) {
        try {
            List<TrackDto> tracks = youTubeService.searchTracks(query, 15).stream()
                    .map(storageService::enrichTrack)
                    .toList();
            List<ArtistDto> artists;
            try {
                artists = youTubeService.searchArtists(query, 6);
            } catch (Exception e) {
                artists = List.of();
            }
            return ResponseEntity.ok(new SearchResponseDto(tracks, artists));
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(Map.of("error", "Error al buscar en YouTube: " + e.getMessage()));
        }
    }

    @GetMapping("/stream")
    public void streamAudio(
            @RequestParam("url") String url,
            HttpServletRequest request,
            HttpServletResponse response
    ) {
        try {
            // 1. Si está descargada localmente en el servidor, reproducir desde disco con soporte Range
            File downloaded = storageService.getDownloadedFile(url);
            if (downloaded != null && downloaded.exists()) {
                serveLocalFileWithRange(downloaded, request, response);
                return;
            }

            // 2. Proxy streaming con soporte Range desde YouTube para que <audio> haga seek sin CORS
            YouTubeService.ResolvedAudio resolved = youTubeService.resolveAudioStream(url);
            Request.Builder reqBuilder = new Request.Builder()
                    .url(resolved.streamUrl())
                    .header("User-Agent", "Mozilla/5.0");

            String rangeHeader = request.getHeader("Range");
            if (rangeHeader != null && !rangeHeader.isBlank()) {
                reqBuilder.header("Range", rangeHeader);
            }

            try (Response upstream = youTubeService.getHttpClient().newCall(reqBuilder.build()).execute()) {
                response.setStatus(upstream.code());
                response.setContentType(
                        upstream.header("Content-Type", resolved.mimeType())
                );
                response.setHeader("Accept-Ranges", "bytes");
                String contentRange = upstream.header("Content-Range");
                if (contentRange != null) response.setHeader("Content-Range", contentRange);
                String contentLength = upstream.header("Content-Length");
                if (contentLength != null) response.setHeader("Content-Length", contentLength);

                if (upstream.body() != null) {
                    try (InputStream in = upstream.body().byteStream();
                         OutputStream out = response.getOutputStream()) {
                        byte[] buf = new byte[16 * 1024];
                        int read;
                        while ((read = in.read(buf)) != -1) {
                            out.write(buf, 0, read);
                        }
                        out.flush();
                    }
                }
            }
        } catch (Exception e) {
            if (!response.isCommitted()) {
                response.setStatus(HttpStatus.BAD_GATEWAY.value());
            }
        }
    }

    private void serveLocalFileWithRange(
            File file,
            HttpServletRequest request,
            HttpServletResponse response
    ) throws Exception {
        long fileLength = file.length();
        String rangeHeader = request.getHeader("Range");
        long start = 0;
        long end = fileLength - 1;

        if (rangeHeader != null && rangeHeader.startsWith("bytes=")) {
            String[] parts = rangeHeader.substring(6).split("-");
            if (!parts[0].isEmpty()) start = Long.parseLong(parts[0]);
            if (parts.length > 1 && !parts[1].isEmpty()) end = Long.parseLong(parts[1]);
            if (end >= fileLength) end = fileLength - 1;
            response.setStatus(HttpServletResponse.SC_PARTIAL_CONTENT);
            response.setHeader("Content-Range", "bytes " + start + "-" + end + "/" + fileLength);
        } else {
            response.setStatus(HttpServletResponse.SC_OK);
        }

        long contentLength = end - start + 1;
        response.setContentType("audio/mp4");
        response.setHeader("Accept-Ranges", "bytes");
        response.setHeader("Content-Length", String.valueOf(contentLength));

        try (RandomAccessFile raf = new RandomAccessFile(file, "r");
             OutputStream out = response.getOutputStream()) {
            raf.seek(start);
            byte[] buf = new byte[16 * 1024];
            long remaining = contentLength;
            while (remaining > 0) {
                int read = raf.read(buf, 0, (int) Math.min(buf.length, remaining));
                if (read == -1) break;
                out.write(buf, 0, read);
                remaining -= read;
            }
            out.flush();
        }
    }

    @GetMapping("/artist")
    public ResponseEntity<?> getArtistProfile(
            @RequestParam(value = "channelUrl", required = false) String channelUrl,
            @RequestParam(value = "name", required = false) String name
    ) {
        try {
            ArtistProfileDto raw = youTubeService.fetchArtistProfile(channelUrl, name);
            List<TrackDto> enriched = raw.songs().stream()
                    .map(storageService::enrichTrack)
                    .toList();
            return ResponseEntity.ok(new ArtistProfileDto(
                    raw.channelUrl(),
                    raw.name(),
                    raw.avatarUrl(),
                    raw.subscriberCount(),
                    enriched,
                    raw.releases()
            ));
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(Map.of("error", "No se pudo cargar el perfil: " + e.getMessage()));
        }
    }

    @GetMapping("/release")
    public ResponseEntity<?> getReleaseTracks(
            @RequestParam("url") String url,
            @RequestParam(value = "artist", required = false) String artist,
            @RequestParam(value = "title", required = false) String title
    ) {
        try {
            List<TrackDto> tracks = youTubeService.fetchReleaseTracks(url, artist, title).stream()
                    .map(storageService::enrichTrack)
                    .toList();
            return ResponseEntity.ok(tracks);
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(Map.of("error", "No se pudo cargar el álbum: " + e.getMessage()));
        }
    }

    @GetMapping("/lyrics")
    public LyricsResponseDto getLyrics(
            @RequestParam("title") String title,
            @RequestParam(value = "artist", required = false, defaultValue = "") String artist,
            @RequestParam(value = "durationMs", required = false, defaultValue = "0") long durationMs
    ) {
        return lyricsService.fetchLyrics(title, artist, durationMs);
    }

    @GetMapping("/library")
    public LibraryStateDto getLibrary() {
        return storageService.getState();
    }

    @PostMapping("/favorites/toggle")
    public Map<String, Object> toggleFavorite(@RequestBody TrackDto track) {
        boolean favorite = storageService.toggleFavorite(track);
        return Map.of("favorite", favorite, "state", storageService.getState());
    }

    @PostMapping("/history")
    public LibraryStateDto recordHistory(@RequestBody TrackDto track) {
        storageService.recordPlayed(track);
        return storageService.getState();
    }

    @PostMapping("/playlists")
    public LibraryStateDto createPlaylist(@RequestBody Map<String, String> body) {
        storageService.createPlaylist(body.getOrDefault("name", "Nueva playlist"));
        return storageService.getState();
    }

    @DeleteMapping("/playlists/{id}")
    public LibraryStateDto deletePlaylist(@PathVariable("id") String id) {
        storageService.deletePlaylist(id);
        return storageService.getState();
    }

    @PostMapping("/playlists/{id}/tracks")
    public LibraryStateDto addTrackToPlaylist(
            @PathVariable("id") String id,
            @RequestBody TrackDto track
    ) {
        storageService.addTrackToPlaylist(id, track);
        return storageService.getState();
    }

    @DeleteMapping("/playlists/{id}/tracks")
    public LibraryStateDto removeTrackFromPlaylist(
            @PathVariable("id") String id,
            @RequestParam("url") String url
    ) {
        storageService.removeTrackFromPlaylist(id, url);
        return storageService.getState();
    }

    @PostMapping("/favorite-artists/toggle")
    public Map<String, Object> toggleFavoriteArtist(@RequestBody ArtistDto artist) {
        boolean favorite = storageService.toggleFavoriteArtist(artist);
        return Map.of("favorite", favorite, "state", storageService.getState());
    }

    @PostMapping("/favorite-albums/toggle")
    public Map<String, Object> toggleFavoriteAlbum(@RequestBody ReleaseDto album) {
        boolean favorite = storageService.toggleFavoriteAlbum(album);
        return Map.of("favorite", favorite, "state", storageService.getState());
    }

    @PostMapping("/downloads")
    public ResponseEntity<?> downloadTrack(@RequestBody TrackDto track) {
        try {
            TrackDto saved = storageService.downloadTrack(track);
            return ResponseEntity.ok(Map.of("track", saved, "state", storageService.getState()));
        } catch (Exception e) {
            return ResponseEntity.status(HttpStatus.BAD_GATEWAY)
                    .body(Map.of("error", "Error al descargar: " + e.getMessage()));
        }
    }

    @DeleteMapping("/downloads")
    public LibraryStateDto deleteDownload(@RequestParam("url") String url) {
        storageService.deleteDownload(url);
        return storageService.getState();
    }

    @GetMapping("/downloads/file")
    public ResponseEntity<?> downloadFileToBrowser(
            @RequestParam("url") String url,
            @RequestParam(value = "filename", required = false, defaultValue = "lumu-audio.m4a") String filename
    ) {
        File file = storageService.getDownloadedFile(url);
        if (file == null || !file.exists()) {
            return ResponseEntity.notFound().build();
        }
        String safeFile = filename.replaceAll("[^a-zA-Z0-9._ -]", "_") + ".m4a";
        return ResponseEntity.ok()
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=\"" + safeFile + "\"")
                .contentType(MediaType.parseMediaType("audio/mp4"))
                .body(new FileSystemResource(file));
    }
}
