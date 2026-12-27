package youtube

import (
	"context"
	"errors"
	"regexp"
	"strconv"
	"strings"
)

const maxScriptBytes = 256 << 10
const maxArchiveBytes = 4 << 20
const maxImportedSources = 500
const maxArchiveIDs = 100000
const archiveBatchSize = 500

// Recognize only the literal source-list form. The command, user and
// container name are never interpreted or used when importing.
var legacySourceLine = regexp.MustCompile(
	"^[ \t]*(#[ \t]*)?docker[ \t]+exec[ \t]+(?:-u[ \t]+[A-Za-z0-9_.-]+[ \t]+)?[A-Za-z0-9_.-]+[ \t]+sh[ \t]+-c[ \t]+\"\\$COMMAND[ \t]+-I[ \t]+([^ \t\"]+)[ \t]+'([^']+)'[ \t]*\"[ \t]*$",
)

var errImportSize = errors.New("The import is too large.")
var errImportEmpty = errors.New("Provide a source script or a YouTube archive.")

type importInput struct {
	Script  string `json:"script"`
	Archive string `json:"archive"`
}

type importSource struct {
	URL    string `json:"url"`
	Label  string `json:"label"`
	Limit  int    `json:"limit"`
	Paused bool   `json:"paused"`
	Kind   string `json:"kind,omitempty"`
	Line   int    `json:"line"`
	Status string `json:"status"`
}

type importArchive struct {
	Valid      int `json:"valid"`
	Existing   int `json:"existing"`
	Duplicates int `json:"duplicates"`
	Ignored    int `json:"ignored"`
}

type importPreview struct {
	Sources []importSource `json:"sources"`
	Archive importArchive  `json:"archive"`
}

type importResult struct {
	SourcesAdded int `json:"sourcesAdded"`
	ArchiveAdded int `json:"archiveAdded"`
}

func contiguousLimit(rangeText string) (int, bool) {
	parts := strings.Split(rangeText, ",")
	if len(parts) < 1 || len(parts) > maxLimit {
		return 0, false
	}
	for i, entry := range parts {
		if entry != strconv.Itoa(i+1) {
			return 0, false
		}
	}
	return len(parts), true
}

func parseScript(text string) ([]importSource, error) {
	sources := []importSource{}
	seen := map[string]bool{}
	label := ""
	for index, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		match := legacySourceLine.FindStringSubmatch(line)
		if match == nil {
			if strings.HasPrefix(line, "# ") {
				label = strings.TrimSpace(strings.TrimPrefix(line, "# "))
				if len(label) > 200 {
					label = ""
				}
			} else {
				label = ""
			}
			continue
		}
		if len(sources) >= maxImportedSources {
			return nil, errImportSize
		}

		source := importSource{URL: match[3], Line: index + 1, Paused: match[1] != ""}
		canonical, kind, err := normalizeSource(source.URL)
		limit, validLimit := contiguousLimit(match[2])
		source.Limit = limit
		switch {
		case errors.Is(err, errUnsupported):
			source.Status = "unsupported"
		case err != nil || !validLimit:
			source.Status = "invalid"
		default:
			source.URL, source.Kind, source.Status = canonical, kind, "ready"
			if kind == "playlist" {
				source.Label = label
			}
			if seen[canonical] {
				source.Status = "duplicate"
			}
			seen[canonical] = true
		}
		sources = append(sources, source)
		label = ""
	}
	return sources, nil
}

func parseArchive(text string) ([]string, importArchive, error) {
	var counts importArchive
	var ids []string
	seen := map[string]bool{}
	for _, line := range strings.Split(text, "\n") {
		fields := strings.Fields(strings.TrimPrefix(line, "\uFEFF"))
		if len(fields) == 0 || strings.HasPrefix(fields[0], "#") {
			continue
		}
		if len(fields) != 2 || !strings.EqualFold(fields[0], "youtube") || !videoID.MatchString(fields[1]) {
			counts.Ignored++
			continue
		}
		id := fields[1]
		if seen[id] {
			counts.Duplicates++
			continue
		}
		if len(ids) >= maxArchiveIDs {
			return nil, counts, errImportSize
		}
		seen[id] = true
		ids = append(ids, id)
	}
	counts.Valid = len(ids)
	return ids, counts, nil
}

func parseImport(input importInput) (importPreview, []string, error) {
	if len(input.Script) > maxScriptBytes || len(input.Archive) > maxArchiveBytes {
		return importPreview{}, nil, errImportSize
	}
	if strings.TrimSpace(input.Script) == "" && strings.TrimSpace(input.Archive) == "" {
		return importPreview{}, nil, errImportEmpty
	}
	sources, err := parseScript(input.Script)
	if err != nil {
		return importPreview{}, nil, err
	}
	ids, archive, err := parseArchive(input.Archive)
	return importPreview{Sources: sources, Archive: archive}, ids, err
}

func archiveBatches(ids []string, visit func(args []any, placeholders string) error) error {
	for start := 0; start < len(ids); start += archiveBatchSize {
		batch := ids[start:min(start+archiveBatchSize, len(ids))]
		args := make([]any, len(batch))
		for i, id := range batch {
			args[i] = id
		}
		if err := visit(args, strings.TrimSuffix(strings.Repeat("?,", len(batch)), ",")); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) previewImport(ctx context.Context, input importInput) (importPreview, error) {
	preview, ids, err := parseImport(input)
	if err != nil {
		return preview, err
	}
	existing, err := s.listSources(ctx)
	if err != nil {
		return preview, err
	}
	urls := make(map[string]bool, len(existing))
	for _, source := range existing {
		urls[source.URL] = true
	}
	for i := range preview.Sources {
		source := &preview.Sources[i]
		if source.Status == "ready" && urls[source.URL] {
			source.Status = "existing"
		}
	}
	err = archiveBatches(ids, func(args []any, placeholders string) error {
		var count int
		err := s.db.QueryRowContext(ctx, "SELECT count(*) FROM archive WHERE video_id IN ("+placeholders+")", args...).Scan(&count)
		preview.Archive.Existing += count
		return err
	})
	return preview, err
}

func (s *Service) applyImport(ctx context.Context, input importInput) (importResult, error) {
	var result importResult
	preview, ids, err := parseImport(input)
	if err != nil {
		return result, err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	var sourceCount int
	if err := tx.QueryRowContext(ctx, "SELECT count(*) FROM sources").Scan(&sourceCount); err != nil {
		return result, err
	}
	for _, entry := range preview.Sources {
		if entry.Status != "ready" {
			continue
		}
		_, err := insertSource(ctx, tx, Source{URL: entry.URL, Kind: entry.Kind, Label: entry.Label, Paused: true, Limit: entry.Limit})
		if errors.Is(err, errSourceTaken) {
			continue
		}
		if err != nil {
			return importResult{}, err
		}
		result.SourcesAdded++
		if sourceCount+result.SourcesAdded > maxSources {
			return importResult{}, errSourceLimit
		}
	}
	err = archiveBatches(ids, func(args []any, _ string) error {
		values := strings.TrimSuffix(strings.Repeat("(?),", len(args)), ",")
		inserted, err := tx.ExecContext(ctx, "INSERT INTO archive(video_id) VALUES "+values+" ON CONFLICT(video_id) DO NOTHING", args...)
		if err != nil {
			return err
		}
		count, err := inserted.RowsAffected()
		result.ArchiveAdded += int(count)
		return err
	})
	if err != nil {
		return importResult{}, err
	}
	if err := tx.Commit(); err != nil {
		return importResult{}, err
	}
	return result, nil
}
