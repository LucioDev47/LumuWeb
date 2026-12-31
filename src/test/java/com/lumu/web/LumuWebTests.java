package com.lumu.web;

import com.lumu.web.model.LumuModels.ArtistDto;
import com.lumu.web.model.LumuModels.LibraryStateDto;
import com.lumu.web.model.LumuModels.LyricLineDto;
import com.lumu.web.model.LumuModels.PlaylistDto;
import com.lumu.web.model.LumuModels.ReleaseDto;
import com.lumu.web.model.LumuModels.TrackDto;
import com.lumu.web.service.LibraryStorageService;
import com.lumu.web.service.LyricsService;
import com.lumu.web.service.YouTubeService;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Path;
import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class LumuWebTests {

    @TempDir
    static Path serverTempDir;

    @LocalServerPort
    int port;

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        registry.add("lumu.data-dir", () -> serverTempDir.toAbsolutePath().toString());
    }

    @Test
    void normalizeTrackQueryCleansYouTubeNoiseAndSplitsArtist() {
        LyricsService.CleanedQuery q1 = LyricsService.normalizeTrackQuery(
                "Soda Stereo - De Música Ligera (Official Video) [HD]",
                "SodaStereoVEVO"
        );
        assertEquals("De Música Ligera", q1.title());
        assertEquals("Soda Stereo", q1.artist());

        LyricsService.CleanedQuery q2 = LyricsService.normalizeTrackQuery(
                "Blinding Lights (Official Audio) ft. Someone",
                "The Weeknd - Topic"
        );
        assertEquals("Blinding Lights", q2.title());
        assertEquals("The Weeknd", q2.artist());
    }

    @Test
    void parseLrcHandlesMultipleTimestampsAndSorts() {
        String lrc = """
                [00:25.50]Segunda línea
                [00:10.00][01:02.25]Estribillo repetido
                [ti:Canción]
                """;
        List<LyricLineDto> lines = LyricsService.parseLrc(lrc);
        assertEquals(3, lines.size());
        assertEquals(10_000L, lines.get(0).timestampMs());
        assertEquals("Estribillo repetido", lines.get(0).text());
        assertEquals(25_500L, lines.get(1).timestampMs());
        assertEquals("Segunda línea", lines.get(1).text());
        assertEquals(62_250L, lines.get(2).timestampMs());
        assertEquals("Estribillo repetido", lines.get(2).text());
    }

    @Test
    void isYouTubeUrlValidatesDomains() {
        assertTrue(YouTubeService.isYouTubeUrl("https://www.youtube.com/watch?v=abc123"));
        assertTrue(YouTubeService.isYouTubeUrl("https://youtu.be/abc123"));
        assertTrue(YouTubeService.isYouTubeUrl("https://music.youtube.com/watch?v=abc123"));
        assertFalse(YouTubeService.isYouTubeUrl("https://example.com/audio.mp3"));
        assertFalse(YouTubeService.isYouTubeUrl(null));
    }

    @Test
    void libraryStoragePersistsFavoritesPlaylistsArtistsAndAlbums(@TempDir Path tempDir) {
        YouTubeService yt = new YouTubeService();
        LibraryStorageService storage = new LibraryStorageService(tempDir.toString(), yt);

        TrackDto track = new TrackDto(
                "yt_1",
                "https://www.youtube.com/watch?v=test1",
                "Persiana Americana",
                "Soda Stereo",
                "Signos",
                290_000L,
                "yt",
                null,
                true,
                false,
                false
        );

        assertTrue(storage.toggleFavorite(track));
        assertEquals(1, storage.getState().favorites().size());
        assertTrue(storage.getState().favorites().get(0).favorite());

        PlaylistDto pl = storage.createPlaylist("Favoritas Rock");
        storage.addTrackToPlaylist(pl.id(), track);
        assertEquals(1, storage.getState().playlists().get(0).tracks().size());

        ArtistDto artist = new ArtistDto("https://www.youtube.com/channel/UC123", "Soda Stereo", null);
        assertTrue(storage.toggleFavoriteArtist(artist));

        ReleaseDto album = new ReleaseDto("https://www.youtube.com/playlist?list=PL123", "Signos", "Soda Stereo", null, 8);
        assertTrue(storage.toggleFavoriteAlbum(album));

        storage.recordPlayed(track);

        // Reload from disk to verify JSON persistence
        LibraryStorageService reloaded = new LibraryStorageService(tempDir.toString(), yt);
        LibraryStateDto state = reloaded.getState();
        assertEquals(1, state.favorites().size());
        assertEquals(1, state.playlists().size());
        assertEquals(1, state.playlists().get(0).tracks().size());
        assertEquals(1, state.favoriteArtists().size());
        assertEquals(1, state.favoriteAlbums().size());
        assertEquals(1, state.recentlyPlayed().size());

        // Remove track and toggle off
        reloaded.removeTrackFromPlaylist(pl.id(), track.url());
        assertEquals(0, reloaded.getState().playlists().get(0).tracks().size());
        assertFalse(reloaded.toggleFavorite(track));
        reloaded.deletePlaylist(pl.id());
        assertEquals(0, reloaded.getState().playlists().size());
    }

    @Test
    void httpServerServesIndexHtmlAndLibraryApi() throws Exception {
        HttpClient client = HttpClient.newHttpClient();

        HttpResponse<String> indexResp = client.send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/")).GET().build(),
                HttpResponse.BodyHandlers.ofString()
        );
        assertEquals(200, indexResp.statusCode());
        assertTrue(indexResp.body().contains("Lumu"));
        assertTrue(indexResp.body().contains("app.js"));

        HttpResponse<String> apiResp = client.send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + "/api/library")).GET().build(),
                HttpResponse.BodyHandlers.ofString()
        );
        assertEquals(200, apiResp.statusCode());
        assertTrue(apiResp.body().contains("\"favorites\""));
        assertTrue(apiResp.body().contains("\"playlists\""));
    }
}
