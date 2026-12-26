package mcpqwb

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jlm-n/qwb/internal/search"
)

const libraryPrefix = "/api/library/v1"

func (api API) libraryTool(ctx context.Context, name string, in row) (any, error) {
	get := func(path string, params url.Values) (any, error) {
		return callAPI(ctx, api.Library, http.MethodGet, libraryPrefix+path, params, nil)
	}
	send := func(method, path string, body any) (any, error) {
		return callAPI(ctx, api.Library, method, libraryPrefix+path, nil, body)
	}
	titlePath := "/media/titles/" + asText(in["key"])
	switch name {
	case "qwb_library_status":
		return get("/status", nil)
	case "qwb_list_library_files", "qwb_list_library_folders", "qwb_list_library_folder_children":
		path, key := "/files", "files"
		if name == "qwb_list_library_folders" {
			path, key = "/folders", "folders"
		} else if name == "qwb_list_library_folder_children" {
			path, key = "/folders/children", "entries"
		}
		value, err := get(path, query(in, "root", "path", "q", "type", "association", "sort", "direction", "offset", "limit"))
		if err != nil {
			return nil, err
		}
		data := object(value)
		result := pageInfo(asInt(data["total"]), in)
		items, _ := data[key].([]any)
		if items == nil {
			items = []any{}
		}
		result[key] = items
		return result, nil
	case "qwb_list_media_titles":
		value, err := get("/media/titles", query(in, "kind", "today"))
		if err != nil {
			return nil, err
		}
		data := object(value)
		pattern, err := search.CompilePattern(strings.TrimSpace(asText(in["q"])))
		if err != nil {
			return nil, err
		}
		queryCtx, cancel := context.WithTimeout(ctx, 750*time.Millisecond)
		defer cancel()
		var matches []row
		for _, title := range rows(data["titles"]) {
			if !sameFields(title, in, "localStatus", "torrentStatus", "matchStatus") ||
				(in["missingEpisodesOnly"] == true && asInt(title["missingEpisodeCount"]) == 0) {
				continue
			}
			fields := []string{asText(title["title"]), asText(title["folder"]), asText(title["year"])}
			fields = append(fields, texts(title["observedFolders"])...)
			fields = append(fields, texts(object(title["metadata"])["aliases"])...)
			ok := asText(in["q"]) == ""
			for _, field := range fields {
				if ok {
					break
				}
				if pattern != nil {
					ok, err = pattern.Match(queryCtx, field)
					if err != nil {
						return nil, err
					}
				} else {
					ok = contains(field, in["q"])
				}
			}
			if ok {
				matches = append(matches, title)
			}
		}
		sortRows(matches, textOr(in["sort"], "title"), in["direction"] == "desc", "title", "key")
		return paged(data, "titles", matches, in), nil
	case "qwb_get_media_title", "qwb_list_media_episodes":
		value, err := get(titlePath, nil)
		if err != nil {
			return nil, err
		}
		data := object(value)
		episodes := rows(data["episodes"])
		day := textOr(in["today"], time.Now().UTC().Format(time.DateOnly))
		if name == "qwb_get_media_title" {
			var total int64
			files := rows(data["files"])
			seasons := map[int]row{}
			for _, file := range files {
				total += asInt64(file["size"])
			}
			for _, episode := range episodes {
				season := asInt(episode["season"])
				counts := seasons[season]
				if counts == nil {
					counts = row{"season": season, "episodeCount": 0, "episodesOnDisk": 0, "missingEpisodeCount": 0}
					seasons[season] = counts
				}
				counts["episodeCount"] = asInt(counts["episodeCount"]) + 1
				if episode["localStatus"] == "present" {
					counts["episodesOnDisk"] = asInt(counts["episodesOnDisk"]) + 1
				}
				if missing(episode, day) {
					counts["missingEpisodeCount"] = asInt(counts["missingEpisodeCount"]) + 1
				}
			}
			summary := slices.Collect(maps.Values(seasons))
			slices.SortFunc(summary, compareSeason)
			return paged(row{"title": data["title"], "providers": data["providers"], "totalSizeBytes": total,
				"episodeCount": len(episodes), "seasons": summary}, "files", files, in), nil
		}
		if object(data["title"])["kind"] != "show" {
			return nil, errors.New("Choose a TV show key to list episodes.")
		}
		matches := episodes[:0]
		for _, episode := range episodes {
			if (in["season"] != nil && asInt(in["season"]) != asInt(episode["season"])) ||
				(in["missingOnly"] == true && !missing(episode, day)) || !sameFields(episode, in, "localStatus", "torrentStatus") {
				continue
			}
			matches = append(matches, episodeSummary(episode, in["includeEvidence"] == true))
		}
		slices.SortStableFunc(matches, compareSeason)
		return paged(row{"title": data["title"]}, "episodes", matches, in), nil
	case "qwb_library_calendar":
		value, err := get("/media/calendar", query(in, "from", "to"))
		if err != nil {
			return nil, err
		}
		data := object(value)
		var matches []row
		for _, episode := range rows(data["episodes"]) {
			if sameFields(episode, in, "showKey", "localStatus", "torrentStatus") {
				matches = append(matches, episodeSummary(episode, in["includeEvidence"] == true))
			}
		}
		sortRows(matches, "airDate", in["direction"] == "desc", "showTitle", "season", "number")
		return paged(data, "episodes", matches, in), nil
	case "qwb_get_show_header":
		return get(titlePath+"/show-header", nil)
	case "qwb_get_media_match_candidates":
		return get(titlePath+"/matches", query(in, "q"))
	case "qwb_match_media_title":
		return updatedTitle(send(http.MethodPut, titlePath+"/match", fields(in, "id")))
	case "qwb_match_movie_from_trackers":
		return send(http.MethodPost, titlePath+"/match-from-trackers", nil)
	case "qwb_search_tvdb_shows":
		return get("/media/shows/search", query(in, "q"))
	case "qwb_add_tv_show":
		return updatedTitle(send(http.MethodPost, "/media/shows", fields(in, "id")))
	case "qwb_set_media_preferred_folder":
		return updatedTitle(send(http.MethodPut, titlePath+"/preferred-folder", fields(in, "folder")))
	case "qwb_get_tvdb_languages":
		return get(titlePath+"/tvdb-language", nil)
	case "qwb_set_tvdb_language":
		return send(http.MethodPut, titlePath+"/tvdb-language", fields(in, "language"))
	case "qwb_refresh_library":
		path := map[string]string{
			"filesystem": "/refresh/filesystem", "movies": "/refresh/filesystem/movies", "tvshows": "/refresh/filesystem/tvshows",
			"torrents": "/refresh/torrents", "metadata": "/refresh/metadata", "tmdb": "/refresh/metadata/tmdb", "tvdb": "/refresh/metadata/tvdb",
		}[asText(in["source"])]
		if path == "" {
			return nil, errors.New("Choose a library source.")
		}
		return send(http.MethodPost, path, nil)
	case "qwb_refresh_media_title":
		switch in["source"] {
		case "metadata":
			return updatedTitle(callAPI(ctx, api.Library, http.MethodPost, libraryPrefix+titlePath+"/refresh-metadata", query(in, "season"), nil))
		case "filesystem":
			if in["season"] != nil {
				return nil, errors.New("Use season with a metadata refresh.")
			}
			return send(http.MethodPost, titlePath+"/refresh-filesystem", nil)
		default:
			return nil, errors.New("Choose a refresh source.")
		}
	case "qwb_preview_library_deletion":
		body := fields(in, "root", "path")
		if in["kind"] == "file" {
			if in["path"] == "" {
				return nil, errors.New("Choose a file path.")
			}
			body["kind"] = "file"
		}
		return send(http.MethodPost, "/folders/delete-preview", body)
	case "qwb_confirm_library_deletion":
		return send(http.MethodPost, "/folders/delete", fields(in, "id"))
	case "qwb_preview_media_deletion":
		if in["deleteFiles"] != true && in["removeTorrents"] != true {
			return nil, errors.New("Choose to delete local files or remove linked torrents.")
		}
		return send(http.MethodPost, titlePath+"/delete-preview", fields(in, "deleteFiles", "removeTorrents"))
	case "qwb_confirm_media_deletion":
		return send(http.MethodPost, titlePath+"/delete-files", fields(in, "id"))
	case "qwb_remove_media_title":
		return send(http.MethodDelete, titlePath, nil)
	case "qwb_search_trackers", "qwb_continue_tracker_search":
		return send(http.MethodPost, "/media/tracker-search", in)
	case "qwb_list_cross_seed_sources", "qwb_list_torrent_add_jobs", "qwb_list_movie_watchlist":
		return listAcquisition(name, in, get)
	case "qwb_preview_torrent_add":
		return send(http.MethodPost, "/media/add-previews", in)
	case "qwb_add_tracker_release":
		selection := object(in["selection"])
		if selection["kind"] == "preview" {
			return send(http.MethodPost, "/media/adds", fields(selection, "previewId"))
		}
		return send(http.MethodPost, "/media/adds", fields(selection, "resultId"))
	case "qwb_get_torrent_add_job":
		return get("/media/add-jobs/"+asText(in["jobId"]), nil)
	case "qwb_act_on_torrent_add_job":
		return send(http.MethodPost, "/media/add-jobs/"+asText(in["jobId"])+"/"+asText(in["action"]), nil)
	case "qwb_search_watchlist_movies":
		return get("/media/watchlist/movies", url.Values{"q": {asText(in["query"])}})
	case "qwb_add_watchlist_movie":
		return send(http.MethodPut, "/media/watchlist/"+asText(in["tmdbId"]), nil)
	case "qwb_remove_watchlist_movie":
		return send(http.MethodDelete, "/media/watchlist/"+asText(in["tmdbId"]), nil)
	default:
		return nil, errors.New("Unknown QWB tool.")
	}
}

func updatedTitle(value any, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	data := object(value)
	return row{"title": data["title"], "episodeCount": len(rows(data["episodes"]))}, nil
}

func missing(episode row, day string) bool {
	date := asText(episode["airDate"])
	return asInt(episode["season"]) >= 1 && date != "" && date < day && episode["localStatus"] == "absent"
}

func compareSeason(a, b row) int {
	x, y := asInt(a["season"]), asInt(b["season"])
	switch {
	case x == y:
		return asInt(a["number"]) - asInt(b["number"])
	case x == 0:
		return 1
	case y == 0:
		return -1
	default:
		return x - y
	}
}

func episodeSummary(episode row, includeEvidence bool) row {
	episode = maps.Clone(episode)
	episode["fileCount"] = len(rows(episode["files"]))
	torrents := make(map[string]bool)
	for _, torrent := range rows(episode["torrents"]) {
		torrents[strings.ToLower(asText(torrent["hash"]))] = true
	}
	episode["torrentCount"] = len(torrents)
	if !includeEvidence {
		delete(episode, "files")
		delete(episode, "torrents")
	}
	return episode
}

func listAcquisition(name string, in row, get func(string, url.Values) (any, error)) (any, error) {
	path, key := "/media/watchlist", "movies"
	if name == "qwb_list_torrent_add_jobs" {
		path, key = "/media/add-jobs", "jobs"
	} else if name == "qwb_list_cross_seed_sources" {
		path, key = "/media/cross-seed-sources", "sources"
	}
	value, err := get(path, nil)
	if err != nil {
		return nil, err
	}
	data := object(value)
	items := rows(data[key])
	matches := items[:0]
	for _, item := range items {
		if key == "jobs" && !sameFields(item, in, "state") {
			continue
		}
		if key == "sources" && asText(in["query"]) != "" {
			values := []string{asText(item["name"]), asText(item["hash"])}
			values = append(values, texts(item["relatedHashes"])...)
			values = append(values, texts(item["trackerHosts"])...)
			if !slices.ContainsFunc(values, func(value string) bool { return contains(value, in["query"]) }) {
				continue
			}
		}
		matches = append(matches, item)
	}
	return paged(data, key, matches, in), nil
}

func query(in row, keys ...string) url.Values {
	result := make(url.Values)
	for _, key := range keys {
		if value, ok := in[key]; ok && value != nil {
			result.Set(key, asText(value))
		}
	}
	for _, key := range keys {
		if key == "limit" && !result.Has(key) {
			result.Set(key, strconv.Itoa(pageLimit(in)))
		}
		if key == "offset" && !result.Has(key) {
			result.Set(key, "0")
		}
	}
	return result
}
