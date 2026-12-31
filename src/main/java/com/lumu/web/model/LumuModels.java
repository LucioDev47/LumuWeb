package com.lumu.web.model;

import java.util.List;

public final class LumuModels {

    private LumuModels() {}

    public record TrackDto(
            String id,
            String url,
            String title,
            String artist,
            String album,
            long durationMs,
            String extension,
            String thumbnailUrl,
            boolean online,
            boolean favorite,
            boolean downloaded
    ) {}

    public record ArtistDto(
            String channelUrl,
            String name,
            String avatarUrl
    ) {}

    public record ReleaseDto(
            String url,
            String title,
            String artistName,
            String thumbnailUrl,
            long streamCount
    ) {}

    public record ArtistProfileDto(
            String channelUrl,
            String name,
            String avatarUrl,
            long subscriberCount,
            List<TrackDto> songs,
            List<ReleaseDto> releases
    ) {}

    public record SearchResponseDto(
            List<TrackDto> tracks,
            List<ArtistDto> artists
    ) {}

    public record PlaylistDto(
            String id,
            String name,
            boolean online,
            long createdAt,
            List<TrackDto> tracks
    ) {}

    public record LyricLineDto(
            long timestampMs,
            String text
    ) {}

    public record LyricsResponseDto(
            List<LyricLineDto> syncedLines,
            String plainLyrics,
            boolean found
    ) {}

    public record LibraryStateDto(
            List<TrackDto> favorites,
            List<PlaylistDto> playlists,
            List<ArtistDto> favoriteArtists,
            List<ReleaseDto> favoriteAlbums,
            List<TrackDto> downloads,
            List<TrackDto> recentlyPlayed
    ) {}
}
