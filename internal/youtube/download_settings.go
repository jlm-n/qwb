package youtube

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
)

const maxDownloadSettingsBytes = 4096
const maxSubtitleLanguages = 12

var subtitleLanguageCode = regexp.MustCompile(`^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,6}$`)

// DownloadSettings is the structured subset of yt-dlp download preferences QWB applies.
type DownloadSettings struct {
	MaxHeight         int      `json:"maxHeight"`
	Container         string   `json:"container"`
	Subtitles         string   `json:"subtitles"`
	SubtitleLanguages []string `json:"subtitleLanguages"`
	EmbedMetadata     bool     `json:"embedMetadata"`
	EmbedThumbnail    bool     `json:"embedThumbnail"`
}

type downloadSettingsView struct {
	Settings  DownloadSettings `json:"settings"`
	Inherited bool             `json:"inherited"`
}

func defaultDownloadSettings() DownloadSettings {
	return DownloadSettings{Container: "auto", Subtitles: "off", SubtitleLanguages: []string{}}
}

func parseDownloadSettings(raw []byte) (DownloadSettings, error) {
	// Pointer fields detect an omitted or null value independently from valid zero values.
	var input struct {
		MaxHeight         *int      `json:"maxHeight"`
		Container         *string   `json:"container"`
		Subtitles         *string   `json:"subtitles"`
		SubtitleLanguages *[]string `json:"subtitleLanguages"`
		EmbedMetadata     *bool     `json:"embedMetadata"`
		EmbedThumbnail    *bool     `json:"embedThumbnail"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&input); err != nil {
		return DownloadSettings{}, errors.New("Invalid YouTube download settings.")
	}
	if input.MaxHeight == nil || input.Container == nil || input.Subtitles == nil || input.SubtitleLanguages == nil ||
		input.EmbedMetadata == nil || input.EmbedThumbnail == nil {
		return DownloadSettings{}, errors.New("Provide every download setting or use the global settings for this source.")
	}
	settings := DownloadSettings{
		MaxHeight:         *input.MaxHeight,
		Container:         *input.Container,
		Subtitles:         *input.Subtitles,
		SubtitleLanguages: *input.SubtitleLanguages,
		EmbedMetadata:     *input.EmbedMetadata,
		EmbedThumbnail:    *input.EmbedThumbnail,
	}
	return settings, validateDownloadSettings(settings)
}

func validateDownloadSettings(settings DownloadSettings) error {
	switch settings.MaxHeight {
	case 0, 480, 720, 1080, 1440, 2160:
	default:
		return errors.New("Choose a supported maximum video resolution.")
	}
	switch settings.Container {
	case "auto", "mp4", "mkv":
	default:
		return errors.New("Choose Auto, MP4, or MKV for the video container.")
	}
	switch settings.Subtitles {
	case "off", "manual", "auto":
	default:
		return errors.New("Choose a supported subtitle mode.")
	}
	if len(settings.SubtitleLanguages) > maxSubtitleLanguages {
		return errors.New("Choose up to 12 subtitle languages.")
	}
	seen := make(map[string]bool, len(settings.SubtitleLanguages))
	for _, language := range settings.SubtitleLanguages {
		key := strings.ToLower(language)
		if !subtitleLanguageCode.MatchString(language) || key == "all" {
			return errors.New("Use subtitle language codes such as en or fr-CA.")
		}
		if seen[key] {
			return errors.New("Each subtitle language can only be listed once.")
		}
		seen[key] = true
	}
	return nil
}

func (s *Service) serveDownloadSettings(w http.ResponseWriter, r *http.Request) {
	var sourceID int64
	if r.PathValue("id") != "" {
		var ok bool
		sourceID, ok = readID(w, r)
		if !ok {
			return
		}
	}
	if r.Method != http.MethodPut {
		view, err := readDownloadSettings(r.Context(), s.db, sourceID)
		respond(w, http.StatusOK, view, err)
		return
	}

	var input struct {
		Settings json.RawMessage `json:"settings"`
	}
	if !decodeBody(w, r, &input, maxDownloadSettingsBytes) {
		return
	}
	if sourceID != 0 && bytes.Equal(input.Settings, []byte("null")) {
		view, err := s.saveDownloadSettings(r.Context(), sourceID, nil)
		respond(w, http.StatusOK, view, err)
		return
	}
	settings, err := parseDownloadSettings(input.Settings)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	view, err := s.saveDownloadSettings(r.Context(), sourceID, &settings)
	respond(w, http.StatusOK, view, err)
}

func readDownloadSettings(ctx context.Context, db sourceReader, sourceID int64) (downloadSettingsView, error) {
	view := downloadSettingsView{Settings: defaultDownloadSettings()}
	var stored string
	var err error
	if sourceID == 0 {
		err = db.QueryRowContext(ctx, `SELECT coalesce((SELECT settings FROM youtube_download_settings WHERE id=1), '')`).Scan(&stored)
	} else {
		err = db.QueryRowContext(ctx, `SELECT coalesce(override.settings, global.settings, ''), override.source_id IS NULL
			FROM sources AS source
			LEFT JOIN youtube_source_download_settings AS override ON override.source_id=source.id
			LEFT JOIN youtube_download_settings AS global ON global.id=1
			WHERE source.id=?`, sourceID).Scan(&stored, &view.Inherited)
	}
	if errors.Is(err, sql.ErrNoRows) {
		return view, errNotFound
	}
	if err != nil || stored == "" {
		return view, err
	}
	view.Settings, err = parseDownloadSettings([]byte(stored))
	return view, err
}

func (s *Service) effectiveDownloadSettings(ctx context.Context, sourceID int64) (DownloadSettings, error) {
	view, err := readDownloadSettings(ctx, s.db, sourceID)
	return view.Settings, err
}

func (s *Service) saveDownloadSettings(ctx context.Context, sourceID int64, settings *DownloadSettings) (downloadSettingsView, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return downloadSettingsView{}, err
	}
	defer tx.Rollback()

	if settings == nil {
		_, err = tx.ExecContext(ctx, `DELETE FROM youtube_source_download_settings WHERE source_id=?`, sourceID)
	} else {
		encoded, jsonErr := json.Marshal(settings)
		if jsonErr != nil {
			return downloadSettingsView{}, jsonErr
		}
		if sourceID == 0 {
			_, err = tx.ExecContext(ctx, `INSERT INTO youtube_download_settings(id,settings) VALUES(1,?)
				ON CONFLICT(id) DO UPDATE SET settings=excluded.settings`, string(encoded))
		} else {
			_, err = tx.ExecContext(ctx, `INSERT INTO youtube_source_download_settings(source_id,settings)
				SELECT id,? FROM sources WHERE id=?
				ON CONFLICT(source_id) DO UPDATE SET settings=excluded.settings`, string(encoded), sourceID)
		}
	}
	if err != nil {
		return downloadSettingsView{}, err
	}
	view, err := readDownloadSettings(ctx, tx, sourceID)
	if err != nil {
		return view, err
	}
	return view, tx.Commit()
}
