package com.lumu.web.service;

import com.lumu.web.model.LumuModels.LyricLineDto;
import com.lumu.web.model.LumuModels.LyricsResponseDto;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONArray;
import org.json.JSONObject;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.TimeUnit;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@Service
public class LyricsService {

    public record CleanedQuery(String title, String artist) {}

    private static final Pattern NOISE_BRACKETS = Pattern.compile(
            "[(\\[\\{][^)\\]\\}]*(official|video|audio|lyric|lyrics|letra|hd|4k|hq|visualizer|mv|m/v|remaster|explicit|clean|version|topic|live|en vivo)[^)\\]\\}]*[)\\]\\}]",
            Pattern.CASE_INSENSITIVE
    );
    private static final Pattern FEAT_PATTERN = Pattern.compile(
            "(\\s*[(\\[]?\\s*(feat\\.?|ft\\.?|featuring)\\s+[^)\\]]+[)\\]]?)",
            Pattern.CASE_INSENSITIVE
    );
    private static final Pattern LRC_TIMESTAMP = Pattern.compile("\\[(\\d{1,2}):(\\d{2})(?:[.:](\\d{1,3}))?]");

    private final OkHttpClient httpClient;
    private final Map<String, LyricsResponseDto> cache = new ConcurrentHashMap<>();

    public LyricsService() {
        this.httpClient = new OkHttpClient.Builder()
                .connectTimeout(12, TimeUnit.SECONDS)
                .readTimeout(15, TimeUnit.SECONDS)
                .build();
    }

    public static CleanedQuery normalizeTrackQuery(String rawTitle, String rawArtist) {
        String artist = (rawArtist == null ? "" : rawArtist)
                .replaceAll("(?i)\\s*-\\s*Topic$", "")
                .replaceAll("(?i)VEVO$", "")
                .replaceAll("(?i)\\s+Official$", "")
                .trim();

        String title = (rawTitle == null ? "" : rawTitle);
        title = NOISE_BRACKETS.matcher(title).replaceAll(" ");
        title = FEAT_PATTERN.matcher(title).replaceAll(" ");
        title = title.replaceAll("\\s*\\|\\s*.*$", "");
        title = title.replaceAll("\\s{2,}", " ").trim();

        int dashIdx = title.indexOf(" - ");
        if (dashIdx > 0 && dashIdx < title.length() - 3) {
            String left = title.substring(0, dashIdx).trim();
            String right = title.substring(dashIdx + 3).trim();
            if (!left.isEmpty() && !right.isEmpty()) {
                artist = left;
                title = right;
            }
        }

        if (artist.equalsIgnoreCase("YouTube") || artist.equalsIgnoreCase("Artista desconocido")) {
            artist = "";
        }

        return new CleanedQuery(title.isEmpty() && rawTitle != null ? rawTitle.trim() : title, artist);
    }

    public static List<LyricLineDto> parseLrc(String rawLrc) {
        if (rawLrc == null || rawLrc.isBlank()) return List.of();
        List<LyricLineDto> lines = new ArrayList<>();
        for (String line : rawLrc.split("\\r?\\n")) {
            Matcher matcher = LRC_TIMESTAMP.matcher(line);
            List<Long> timestamps = new ArrayList<>();
            while (matcher.find()) {
                long min = Long.parseLong(matcher.group(1));
                long sec = Long.parseLong(matcher.group(2));
                String frac = matcher.group(3);
                long ms = 0L;
                if (frac != null && !frac.isEmpty()) {
                    if (frac.length() == 1) ms = Long.parseLong(frac) * 100L;
                    else if (frac.length() == 2) ms = Long.parseLong(frac) * 10L;
                    else ms = Long.parseLong(frac.substring(0, 3));
                }
                timestamps.add(min * 60_000L + sec * 1_000L + ms);
            }
            if (timestamps.isEmpty()) continue;
            String text = LRC_TIMESTAMP.matcher(line).replaceAll("").trim();
            if (text.isEmpty()) continue;
            for (long ts : timestamps) {
                lines.add(new LyricLineDto(ts, text));
            }
        }
        lines.sort(Comparator.comparingLong(LyricLineDto::timestampMs));
        return lines;
    }

    public LyricsResponseDto fetchLyrics(String rawTitle, String rawArtist, long durationMs) {
        String key = (rawTitle + "|" + rawArtist + "|" + (durationMs / 1000L)).toLowerCase();
        LyricsResponseDto cached = cache.get(key);
        if (cached != null) return cached;

        CleanedQuery cleaned = normalizeTrackQuery(rawTitle, rawArtist);
        Long durationSec = durationMs > 0 ? durationMs / 1000L : null;

        LyricsResponseDto result = null;
        if (!cleaned.title().isBlank() && !cleaned.artist().isBlank()) {
            result = fetchExact(cleaned.title(), cleaned.artist(), durationSec);
        }
        if (result == null) {
            String combined = (cleaned.artist() + " " + cleaned.title()).trim();
            if (!combined.isBlank()) {
                result = searchBest(combined, durationSec);
            }
        }
        if (result == null && !cleaned.title().isBlank()) {
            result = searchBest(cleaned.title(), durationSec);
        }

        if (result == null) {
            result = new LyricsResponseDto(List.of(), null, false);
        } else {
            cache.put(key, result);
        }
        return result;
    }

    private LyricsResponseDto fetchExact(String trackName, String artistName, Long durationSec) {
        HttpUrl.Builder ub = HttpUrl.parse("https://lrclib.net/api/get").newBuilder()
                .addQueryParameter("track_name", trackName)
                .addQueryParameter("artist_name", artistName);
        if (durationSec != null) {
            ub.addQueryParameter("duration", durationSec.toString());
        }
        Request req = new Request.Builder()
                .url(ub.build())
                .header("User-Agent", "LumuWeb/1.0.0 (Spring Boot)")
                .get()
                .build();
        try (Response resp = httpClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) return null;
            return parseObject(new JSONObject(resp.body().string()));
        } catch (Exception e) {
            return null;
        }
    }

    private LyricsResponseDto searchBest(String query, Long targetDurationSec) {
        HttpUrl url = HttpUrl.parse("https://lrclib.net/api/search").newBuilder()
                .addQueryParameter("q", query)
                .build();
        Request req = new Request.Builder()
                .url(url)
                .header("User-Agent", "LumuWeb/1.0.0 (Spring Boot)")
                .get()
                .build();
        try (Response resp = httpClient.newCall(req).execute()) {
            if (!resp.isSuccessful() || resp.body() == null) return null;
            JSONArray array = new JSONArray(resp.body().string());
            JSONObject best = null;
            long bestScore = Long.MAX_VALUE;
            for (int i = 0; i < array.length(); i++) {
                JSONObject obj = array.optJSONObject(i);
                if (obj == null) continue;
                String synced = cleanNullable(obj.optString("syncedLyrics", null));
                String plain = cleanNullable(obj.optString("plainLyrics", null));
                if (synced == null && plain == null) continue;
                long dur = Math.round(obj.optDouble("duration", -1));
                long durPenalty = (targetDurationSec != null && dur > 0) ? Math.abs(dur - targetDurationSec) : 15L;
                long syncPenalty = synced != null ? 0L : 1000L;
                long score = syncPenalty + durPenalty;
                if (score < bestScore) {
                    bestScore = score;
                    best = obj;
                }
            }
            return best != null ? parseObject(best) : null;
        } catch (Exception e) {
            return null;
        }
    }

    private LyricsResponseDto parseObject(JSONObject obj) {
        String synced = cleanNullable(obj.optString("syncedLyrics", null));
        String plain = cleanNullable(obj.optString("plainLyrics", null));
        List<LyricLineDto> lines = parseLrc(synced);
        if (lines.isEmpty() && plain == null) return null;
        return new LyricsResponseDto(lines, plain, true);
    }

    private static String cleanNullable(String s) {
        if (s == null || s.isBlank() || s.equals("null")) return null;
        return s;
    }
}
