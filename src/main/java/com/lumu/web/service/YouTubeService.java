package com.lumu.web.service;

import com.lumu.web.model.LumuModels.ArtistDto;
import com.lumu.web.model.LumuModels.ArtistProfileDto;
import com.lumu.web.model.LumuModels.ReleaseDto;
import com.lumu.web.model.LumuModels.TrackDto;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.RequestBody;
import org.schabi.newpipe.extractor.InfoItem;
import org.schabi.newpipe.extractor.MediaFormat;
import org.schabi.newpipe.extractor.NewPipe;
import org.schabi.newpipe.extractor.ServiceList;
import org.schabi.newpipe.extractor.StreamingService;
import org.schabi.newpipe.extractor.channel.ChannelInfo;
import org.schabi.newpipe.extractor.channel.ChannelInfoItem;
import org.schabi.newpipe.extractor.channel.tabs.ChannelTabExtractor;
import org.schabi.newpipe.extractor.channel.tabs.ChannelTabs;
import org.schabi.newpipe.extractor.downloader.Downloader;
import org.schabi.newpipe.extractor.downloader.Request;
import org.schabi.newpipe.extractor.downloader.Response;
import org.schabi.newpipe.extractor.linkhandler.ListLinkHandler;
import org.schabi.newpipe.extractor.playlist.PlaylistInfo;
import org.schabi.newpipe.extractor.playlist.PlaylistInfoItem;
import org.schabi.newpipe.extractor.search.SearchExtractor;
import org.schabi.newpipe.extractor.stream.AudioStream;
import org.schabi.newpipe.extractor.stream.StreamInfo;
import org.schabi.newpipe.extractor.stream.StreamInfoItem;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;

@Service
public class YouTubeService {

    public record ResolvedAudio(String streamUrl, String mimeType) {}

    private record CachedStream(ResolvedAudio audio, long cachedAtMs) {}

    private static final long STREAM_CACHE_TTL_MS = 60L * 60L * 1000L;
    private static final String USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

    private final OkHttpClient httpClient;
    private final Map<String, CachedStream> streamCache = new ConcurrentHashMap<>();
    private volatile boolean initialized = false;

    public YouTubeService() {
        this.httpClient = new OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(25, TimeUnit.SECONDS)
                .build();
    }

    public OkHttpClient getHttpClient() {
        return httpClient;
    }

    private void ensureInitialized() {
        if (initialized) return;
        synchronized (this) {
            if (!initialized) {
                NewPipe.init(new OkHttpDownloader(httpClient));
                initialized = true;
            }
        }
    }

    public List<TrackDto> searchTracks(String query, int limit) throws Exception {
        String clean = query == null ? "" : query.trim();
        if (clean.isEmpty()) return List.of();
        ensureInitialized();

        StreamingService yt = ServiceList.YouTube;
        SearchExtractor extractor = yt.getSearchExtractor(clean);
        extractor.fetchPage();

        List<TrackDto> tracks = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (InfoItem item : extractor.getInitialPage().getItems()) {
            if (item instanceof StreamInfoItem stream && stream.getDuration() > 0 && seen.add(stream.getUrl())) {
                tracks.add(toTrackDto(stream, stream.getUploaderName(), "YouTube"));
                if (tracks.size() >= limit) break;
            }
        }
        return tracks;
    }

    public List<ArtistDto> searchArtists(String query, int limit) throws Exception {
        String clean = query == null ? "" : query.trim();
        if (clean.isEmpty()) return List.of();
        ensureInitialized();

        StreamingService yt = ServiceList.YouTube;
        SearchExtractor extractor = yt.getSearchExtractor(clean, List.of("channels"), "");
        extractor.fetchPage();

        List<ArtistDto> artists = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (InfoItem item : extractor.getInitialPage().getItems()) {
            if (item instanceof ChannelInfoItem ch && seen.add(ch.getUrl())) {
                String avatar = ch.getThumbnails().stream()
                        .max(Comparator.comparingInt(img -> img.getWidth()))
                        .map(img -> img.getUrl())
                        .orElse(null);
                artists.add(new ArtistDto(
                        ch.getUrl(),
                        ch.getName() == null || ch.getName().isBlank() ? "Artista" : ch.getName(),
                        avatar
                ));
                if (artists.size() >= limit) break;
            }
        }
        return artists;
    }

    public ResolvedAudio resolveAudioStream(String youtubeUrl) throws Exception {
        long now = System.currentTimeMillis();
        CachedStream cached = streamCache.get(youtubeUrl);
        if (cached != null && (now - cached.cachedAtMs) < STREAM_CACHE_TTL_MS) {
            return cached.audio;
        }

        ensureInitialized();
        StreamInfo info = StreamInfo.getInfo(ServiceList.YouTube, youtubeUrl);
        List<AudioStream> valid = info.getAudioStreams().stream()
                .filter(s -> s.getContent() != null && !s.getContent().isBlank())
                .toList();

        AudioStream best = valid.stream()
                .filter(s -> s.getFormat() == MediaFormat.M4A)
                .max(Comparator.comparingInt(AudioStream::getAverageBitrate))
                .or(() -> valid.stream().max(Comparator.comparingInt(AudioStream::getAverageBitrate)))
                .orElseThrow(() -> new IOException("No se encontró flujo de audio para " + youtubeUrl));

        String mime = (best.getFormat() != null && best.getFormat().mimeType != null)
                ? best.getFormat().mimeType
                : "audio/mp4";
        ResolvedAudio resolved = new ResolvedAudio(best.getContent(), mime);
        streamCache.put(youtubeUrl, new CachedStream(resolved, now));
        return resolved;
    }

    public ArtistProfileDto fetchArtistProfile(String channelUrl, String artistName) throws Exception {
        ensureInitialized();
        StreamingService yt = ServiceList.YouTube;

        String resolvedUrl = channelUrl;
        if (resolvedUrl == null || resolvedUrl.isBlank()) {
            List<ArtistDto> found = searchArtists(artistName, 1);
            if (found.isEmpty()) {
                throw new IOException("No se encontró el canal de " + artistName);
            }
            resolvedUrl = found.get(0).channelUrl();
        }

        ChannelInfo info = ChannelInfo.getInfo(yt, resolvedUrl);
        String resolvedName = (info.getName() != null && !info.getName().isBlank())
                ? info.getName()
                : (artistName != null ? artistName : "Artista");
        String avatarUrl = info.getAvatars().stream()
                .max(Comparator.comparingInt(img -> img.getWidth()))
                .map(img -> img.getUrl())
                .orElse(null);

        List<TrackDto> songs = new ArrayList<>();
        Set<String> seenSongs = new HashSet<>();
        List<ReleaseDto> releases = new ArrayList<>();
        Set<String> seenReleases = new HashSet<>();

        List<ListLinkHandler> tabs = info.getTabs().stream()
                .filter(tab -> tab.getContentFilters().stream().anyMatch(f ->
                        f.equalsIgnoreCase(ChannelTabs.VIDEOS)
                                || f.equalsIgnoreCase(ChannelTabs.PLAYLISTS)
                                || f.equalsIgnoreCase(ChannelTabs.ALBUMS)
                                || f.equalsIgnoreCase(ChannelTabs.TRACKS)))
                .toList();
        if (tabs.isEmpty()) {
            tabs = info.getTabs().stream().limit(3).toList();
        }

        for (ListLinkHandler tab : tabs) {
            try {
                ChannelTabExtractor tabExtractor = yt.getChannelTabExtractor(tab);
                tabExtractor.fetchPage();
                for (InfoItem item : tabExtractor.getInitialPage().getItems()) {
                    if (item instanceof StreamInfoItem stream && stream.getDuration() > 0 && seenSongs.add(stream.getUrl())) {
                        songs.add(toTrackDto(stream, resolvedName, "YouTube"));
                    } else if (item instanceof PlaylistInfoItem pl && seenReleases.add(pl.getUrl())) {
                        String thumb = pl.getThumbnails().stream()
                                .max(Comparator.comparingInt(img -> img.getWidth()))
                                .map(img -> img.getUrl())
                                .orElse(null);
                        releases.add(new ReleaseDto(
                                pl.getUrl(),
                                pl.getName() == null || pl.getName().isBlank() ? "Lanzamiento" : pl.getName(),
                                resolvedName,
                                thumb,
                                pl.getStreamCount()
                        ));
                    }
                }
            } catch (Exception ignored) {
                // Skip individual tab failures gracefully
            }
        }

        return new ArtistProfileDto(
                resolvedUrl,
                resolvedName,
                avatarUrl,
                info.getSubscriberCount(),
                songs,
                releases
        );
    }

    public List<TrackDto> fetchReleaseTracks(String playlistUrl, String artistName, String releaseTitle) throws Exception {
        ensureInitialized();
        PlaylistInfo info = PlaylistInfo.getInfo(ServiceList.YouTube, playlistUrl);
        List<TrackDto> tracks = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (InfoItem item : info.getRelatedItems()) {
            if (item instanceof StreamInfoItem stream && stream.getDuration() > 0 && seen.add(stream.getUrl())) {
                String artist = (stream.getUploaderName() != null && !stream.getUploaderName().isBlank())
                        ? stream.getUploaderName()
                        : (artistName != null ? artistName : "YouTube");
                String album = (releaseTitle != null && !releaseTitle.isBlank()) ? releaseTitle : "YouTube";
                tracks.add(toTrackDto(stream, artist, album));
            }
        }
        return tracks;
    }

    private TrackDto toTrackDto(StreamInfoItem item, String fallbackArtist, String album) {
        String thumb = item.getThumbnails().stream()
                .max(Comparator.comparingInt(img -> img.getWidth()))
                .map(img -> img.getUrl())
                .orElse(null);
        String title = (item.getName() == null || item.getName().isBlank()) ? "Sin título" : item.getName();
        String artist = (fallbackArtist == null || fallbackArtist.isBlank()) ? "YouTube" : fallbackArtist;
        String id = "yt_" + Integer.toUnsignedString(item.getUrl().hashCode());
        return new TrackDto(
                id,
                item.getUrl(),
                title,
                artist,
                album,
                Math.max(0L, item.getDuration() * 1000L),
                "yt",
                thumb,
                true,
                false,
                false
        );
    }

    public static boolean isYouTubeUrl(String url) {
        if (url == null) return false;
        String lower = url.toLowerCase();
        return lower.startsWith("https://www.youtube.com/")
                || lower.startsWith("https://youtube.com/")
                || lower.startsWith("https://youtu.be/")
                || lower.startsWith("https://music.youtube.com/");
    }

    private static class OkHttpDownloader extends Downloader {
        private final OkHttpClient client;

        OkHttpDownloader(OkHttpClient client) {
            this.client = client;
        }

        @Override
        public Response execute(Request request) throws IOException {
            okhttp3.Request.Builder builder = new okhttp3.Request.Builder()
                    .url(request.url())
                    .header("User-Agent", USER_AGENT);

            Map<String, List<String>> headers = request.headers();
            if (headers != null) {
                for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                    for (String val : entry.getValue()) {
                        builder.addHeader(entry.getKey(), val);
                    }
                }
            }

            byte[] data = request.dataToSend();
            String method = request.httpMethod() == null ? "GET" : request.httpMethod().toUpperCase();
            switch (method) {
                case "POST" -> builder.post(RequestBody.create(
                        data != null ? data : new byte[0],
                        MediaType.parse("application/json; charset=utf-8")
                ));
                case "HEAD" -> builder.head();
                default -> builder.get();
            }

            try (okhttp3.Response resp = client.newCall(builder.build()).execute()) {
                String body = resp.body() != null ? resp.body().string() : "";
                return new Response(
                        resp.code(),
                        resp.message(),
                        resp.headers() != null ? resp.headers().toMultimap() : Collections.emptyMap(),
                        body,
                        resp.request().url().toString()
                );
            }
        }
    }
}
