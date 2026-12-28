package youtube

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path"
	"slices"
	"strings"
	"time"
	"unicode"

	"golang.org/x/text/cases"
	"golang.org/x/text/unicode/norm"
)

const maxDailyEpisodeIndex = 999999

// Freeze only the publishing episode's slot. The catalog supplies the ordering
// of all other known episodes that day, independently of download completion.
func reserveEpisodeIndex(ctx context.Context, tx *sql.Tx, sourceID int64, video Video, day string) (int, error) {
	var index int
	err := tx.QueryRowContext(ctx, `SELECT episode_index FROM source_episode_numbers
		WHERE source_id=? AND air_date=? AND video_id=?`, sourceID, day, video.ID).Scan(&index)
	if !errors.Is(err, sql.ErrNoRows) {
		return index, err
	}
	used, assigned, err := reservedEpisodeIndexes(ctx, tx, sourceID, day)
	if err != nil {
		return 0, err
	}
	peers, err := unassignedEpisodes(ctx, tx, sourceID, video, day, assigned)
	if err != nil {
		return 0, err
	}
	var fallback []Video
	for _, peer := range peers {
		preferred, priority := preferredEpisodeIndex(peer, day)
		if priority == 2 || used[preferred] {
			fallback = append(fallback, peer)
			continue
		}
		used[preferred] = true
		if peer.ID == video.ID {
			index = preferred
		}
	}
	next := 1
	for _, peer := range fallback {
		for used[next] {
			next++
		}
		if peer.ID == video.ID {
			index = next
			break
		}
		next++
	}
	if index > maxDailyEpisodeIndex {
		return 0, errors.New("No YouTube episode numbers are available for this date.")
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO source_episode_numbers(source_id, air_date, video_id, episode_index)
		VALUES (?,?,?,?)`, sourceID, day, video.ID, index)
	return index, err
}

func reservedEpisodeIndexes(ctx context.Context, tx *sql.Tx, sourceID int64, day string) (map[int]bool, map[string]bool, error) {
	rows, err := tx.QueryContext(ctx, `SELECT episode_index, video_id FROM source_episode_numbers WHERE source_id=? AND air_date=?`, sourceID, day)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()
	used, assigned := make(map[int]bool), make(map[string]bool)
	for rows.Next() {
		var index int
		var id string
		if err := rows.Scan(&index, &id); err != nil {
			return nil, nil, err
		}
		used[index], assigned[id] = true, true
	}
	return used, assigned, rows.Err()
}

func unassignedEpisodes(ctx context.Context, tx *sql.Tx, sourceID int64, target Video, day string, assigned map[string]bool) ([]Video, error) {
	rows, err := tx.QueryContext(ctx, `SELECT video_id,title,youtube_index,publication_time FROM source_videos
		WHERE source_id=? AND air_date=? AND video_id<>?`, sourceID, day, target.ID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	peers := []Video{target}
	for rows.Next() {
		var peer Video
		if err := rows.Scan(&peer.ID, &peer.Title, &peer.YouTubeIndex, &peer.PublishedTimestamp); err != nil {
			return nil, err
		}
		if !assigned[peer.ID] {
			peers = append(peers, peer)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	fold := cases.Fold()
	keys := make(map[string]string, len(peers))
	for _, peer := range peers {
		keys[peer.ID] = fold.String(norm.NFC.String(peer.Title))
	}
	slices.SortFunc(peers, func(a, b Video) int {
		_, priorityA := preferredEpisodeIndex(a, day)
		_, priorityB := preferredEpisodeIndex(b, day)
		if priorityA != priorityB {
			return priorityA - priorityB
		}
		if compared := strings.Compare(keys[a.ID], keys[b.ID]); compared != 0 {
			return compared
		}
		return strings.Compare(a.ID, b.ID)
	})
	return peers, nil
}

func preferredEpisodeIndex(video Video, day string) (int, int) {
	if video.YouTubeIndex > 0 && video.YouTubeIndex <= maxDailyEpisodeIndex {
		return video.YouTubeIndex, 0
	}
	if video.PublishedTimestamp > 0 {
		published := time.Unix(video.PublishedTimestamp, 0).UTC()
		if published.Format(time.DateOnly) == day {
			return published.Hour()*10000 + published.Minute()*100 + published.Second(), 1
		}
	}
	return 0, 2
}

func downloadFilename(source Source, video Video, day, extension string, index int, checksum uint32) string {
	channel := filenamePart(video.Channel, 64)
	if channel == "" {
		channel = filenamePart(source.Title, 64)
	}
	if channel == "" {
		channel = filenamePart(source.Label, 64)
	}
	if channel == "" {
		channel = filenamePart(path.Base(source.LocalFolder), 64)
	}
	if channel == "" {
		channel = "YouTube"
	}
	title := filenamePart(video.Title, 136)
	if title == "" || video.Title == video.ID {
		title = "Video"
	}
	marker := "Undated"
	if date, err := time.Parse(time.DateOnly, day); err == nil {
		marker = fmt.Sprintf("S%sE%s%06d", date.Format("2006"), date.Format("20060102"), index)
	}
	return fmt.Sprintf("%s.%s.%s.%08X%s", channel, marker, title, checksum, extension)
}

func filenamePart(value string, limit int) string {
	parts := strings.FieldsFunc(norm.NFC.String(value), func(r rune) bool {
		return !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r)
	})
	return strings.TrimRight(boundedText(strings.Join(parts, "."), limit), ".")
}
