package providers

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"sync"
)

const (
	episodePageSize        = 500
	maxEpisodePages        = 200
	translationConcurrency = 6
)

type tvdbEpisode struct {
	Episode
	language string
}

func readEpisode(entry record) (tvdbEpisode, error) {
	id, goodID := numeric(entry["id"], false)
	season, goodSeason := numeric(entry["seasonNumber"], false)
	number, goodNumber := numeric(entry["number"], false)
	if !goodID || !validProviderID(id) || !goodSeason || !goodNumber {
		return tvdbEpisode{}, errors.New("TVDB returned an invalid episode record")
	}
	absolute, _ := numeric(entry["absoluteNumber"], false)
	return tvdbEpisode{
		Episode:  Episode{ID: id, Season: int(season), Number: int(number), AbsoluteNumber: int(absolute), Title: entry.text("name"), AirDate: date(entry.text("aired"))},
		language: languageID(entry.text("language")),
	}, nil
}

func (t *tvdb) episodes(ctx context.Context, id int64, language string, season *int) ([]Episode, error) {
	endpoint := seriesPath(id) + "/episodes/official"
	rows, original, err := t.episodeRows(ctx, endpoint, season)
	if err != nil {
		return nil, err
	}
	target := languageID(language)
	if target == "" {
		target = original
	}
	episodes := make([]tvdbEpisode, 0, len(rows))
	var needsNames []int64
	for _, row := range rows {
		episode, err := readEpisode(row)
		if err != nil {
			return nil, err
		}
		if season != nil && episode.Season != *season {
			return nil, errors.New("TVDB returned an episode outside the requested season")
		}
		if episode.language == "" {
			episode.language = original
		}
		if target != "" && (episode.Title == "" || episode.language != target) {
			needsNames = append(needsNames, episode.ID)
		}
		episodes = append(episodes, episode)
	}
	var names map[int64]string
	if len(needsNames) > 0 {
		if season == nil {
			names, err = t.translatedEpisodeNames(ctx, endpoint+"/"+target, needsNames)
		} else {
			names, err = t.seasonEpisodeNames(ctx, needsNames, target)
		}
		if err != nil {
			return nil, err
		}
	}
	result := make([]Episode, 0, len(episodes))
	for _, episode := range episodes {
		if localized := names[episode.ID]; localized != "" && localized != episode.Title {
			if episode.Title != "" {
				episode.Aliases = []string{episode.Title}
			}
			episode.Title = localized
		}
		if episode.Title == "" {
			episode.Title = "Episode " + strconv.Itoa(episode.Number)
		}
		result = append(result, episode.Episode)
	}
	sort.Slice(result, func(i, j int) bool {
		left, right := result[i], result[j]
		if left.Season != right.Season {
			return left.Season < right.Season
		}
		if left.Number != right.Number {
			return left.Number < right.Number
		}
		return left.ID < right.ID
	})
	return result, nil
}

func (t *tvdb) episodeRows(ctx context.Context, endpoint string, season *int) (map[int64]record, string, error) {
	records := map[int64]record{}
	var original string
	for page := 0; page < maxEpisodePages; page++ {
		params := url.Values{"page": {strconv.Itoa(page)}}
		if season != nil {
			params.Set("season", strconv.Itoa(*season))
		}
		result, err := t.get(ctx, endpoint, params)
		if err != nil {
			return nil, "", err
		}
		data := object(result["data"])
		series := object(data["series"])
		rows := array(data["episodes"])
		if len(data.firstRaw("episodes")) == 0 {
			rows = array(series["episodes"])
		}
		if rows == nil {
			return nil, "", errors.New("TVDB returned an invalid episode page")
		}
		if original == "" {
			original = languageID(series.text("originalLanguage"))
		}
		for _, row := range rows {
			entry := object(row)
			id, _ := numeric(entry["id"], false)
			if !validProviderID(id) {
				return nil, "", errors.New("TVDB returned an invalid episode record")
			}
			if _, exists := records[id]; exists {
				return nil, "", errors.New("TVDB returned overlapping episode pages")
			}
			records[id] = entry
		}
		next, err := nextEpisodePage(object(result["links"]), page, len(rows), len(records))
		if err != nil {
			return nil, "", err
		}
		if !next {
			return records, original, nil
		}
	}
	return nil, "", errors.New("TVDB returned too many episode pages")
}

func nextEpisodePage(links record, page, count, totalRead int) (bool, error) {
	next, explicit := links["next"]
	switch string(next) {
	case "", "null", "false", "0", `""`:
		// A missing next link can be inferred from total_items or a full page.
	default:
		number, valid := numeric(next, true)
		if !valid {
			link, err := url.Parse(text(next))
			if err == nil {
				number, valid = numeric([]byte(link.Query().Get("page")), false)
			}
		}
		if !valid || number != int64(page+1) || count == 0 {
			return false, errors.New("TVDB returned invalid episode pagination")
		}
		return true, nil
	}
	total, known := numeric(links["total_items"], false)
	if known && int64(totalRead) < total {
		if !explicit && count > 0 {
			return true, nil
		}
		return false, errors.New("TVDB returned an incomplete episode catalog")
	}
	return !explicit && !known && count == episodePageSize, nil
}

func (t *tvdb) translatedEpisodeNames(ctx context.Context, endpoint string, needed []int64) (map[int64]string, error) {
	rows, _, err := t.episodeRows(ctx, endpoint, nil)
	if hasStatus(err, http.StatusNotFound) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	names := make(map[int64]string, len(needed))
	for _, id := range needed {
		names[id] = rows[id].text("name")
	}
	return names, nil
}

func (t *tvdb) seasonEpisodeNames(ctx context.Context, needed []int64, language string) (map[int64]string, error) {
	names := make(map[int64]string, len(needed))
	for start := 0; start < len(needed); start += translationConcurrency {
		batch := needed[start:min(start+translationConcurrency, len(needed))]
		results := make([]struct {
			name string
			err  error
		}, len(batch))
		var group sync.WaitGroup
		for index, id := range batch {
			group.Go(func() {
				endpoint := "episodes/" + strconv.FormatInt(id, 10) + "/translations/" + language
				value, err := t.getOptional(ctx, endpoint)
				results[index].name, results[index].err = object(value["data"]).text("name"), err
			})
		}
		group.Wait()
		for index, id := range batch {
			if results[index].err != nil {
				return nil, results[index].err
			}
			names[id] = results[index].name
		}
	}
	return names, nil
}
