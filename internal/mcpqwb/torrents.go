package mcpqwb

import (
	"context"
	"errors"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const torrentPrefix = "/api/v2/torrents/"

var hashPattern = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

var torrentTools = map[string]bool{
	"qwb_list_torrents": true, "qwb_summarize_torrents": true, "qwb_get_torrent": true,
	"qwb_list_torrent_files": true, "qwb_list_torrent_trackers": true, "qwb_get_torrent_labels": true,
	"qwb_control_torrents": true, "qwb_set_torrent_category": true, "qwb_update_torrent_tags": true, "qwb_remove_torrents": true,
}

func (api API) torrentTool(ctx context.Context, name string, in row) (any, error) {
	get := func(path string, params url.Values) (any, error) {
		return callAPI(ctx, api.Torrents, http.MethodGet, torrentPrefix+path, params, nil)
	}
	post := func(path string, form url.Values) (any, error) {
		return callAPI(ctx, api.Torrents, http.MethodPost, torrentPrefix+path, nil, form)
	}
	hash := strings.ToLower(asText(in["hash"]))
	if hash != "" && !hashPattern.MatchString(hash) {
		return nil, errors.New("Choose a valid torrent hash.")
	}
	form := url.Values{"hash": {hash}}
	switch name {
	case "qwb_list_torrents", "qwb_summarize_torrents":
		items, err := filteredTorrents(in, get)
		if err != nil {
			return nil, err
		}
		if name == "qwb_summarize_torrents" {
			return summarize(items, in), nil
		}
		sortRows(items, textOr(in["sort"], "name"), in["direction"] == "desc", "hash")
		return paged(nil, "items", items, in), nil
	case "qwb_get_torrent":
		value, err := get("info", url.Values{"hashes": {hash}})
		if err != nil {
			return nil, err
		}
		items := rows(value)
		index := slices.IndexFunc(items, func(torrent row) bool { return strings.EqualFold(hash, asText(torrent["hash"])) })
		if index < 0 {
			return nil, errors.New("The requested torrent was not found.")
		}
		props, err := post("properties", form)
		if err != nil {
			return nil, err
		}
		torrent := items[index]
		detail := torrentRow(torrent)
		for output, source := range map[string]string{
			"contentPath": "content_path", "savePath": "save_path", "downloadPath": "download_path", "private": "private",
			"automaticManagement": "auto_tmm", "hasMetadata": "has_metadata", "forceStart": "force_start",
		} {
			if value, ok := torrent[source]; ok {
				detail[output] = value
			}
		}
		properties := object(props)
		detail["createdAt"] = unixDate(properties["creation_date"])
		copyCounts(detail, properties, map[string]string{
			"seedingSeconds": "seeding_time", "activeSeconds": "time_elapsed", "averageDownloadSpeedBytesPerSecond": "dl_speed_avg",
			"averageUploadSpeedBytesPerSecond": "up_speed_avg", "downloadLimitBytesPerSecond": "dl_limit", "uploadLimitBytesPerSecond": "up_limit",
			"connections": "nb_connections", "swarmPeers": "peers_total", "swarmSeeds": "seeds_total", "piecesAvailable": "pieces_have",
			"piecesTotal": "pieces_num", "wastedBytes": "total_wasted",
		})
		return detail, nil
	case "qwb_list_torrent_files":
		value, err := post("files", form)
		if err != nil {
			return nil, err
		}
		items := make([]row, 0)
		for _, file := range rows(value) {
			priority := numericString(file["priority"])
			if !contains(asText(file["name"]), in["search"]) || (in["wantedOnly"] == true && priority <= 0) ||
				(in["unfinishedOnly"] == true && count(file["progress"]) >= 1) {
				continue
			}
			items = append(items, row{"index": file["index"], "path": file["name"], "sizeBytes": finite(file["size"]),
				"progress": file["progress"], "priority": priority, "available": finite(file["availability"])})
		}
		sortRows(items, textOr(in["sort"], "index"), in["direction"] == "desc", "index")
		return paged(row{"hash": hash}, "items", items, in), nil
	case "qwb_list_torrent_trackers":
		value, err := post("trackers", form)
		if err != nil {
			return nil, err
		}
		items := rows(value)
		for i, tracker := range items {
			items[i] = trackerRow(tracker)
		}
		return paged(row{"hash": hash}, "items", items, in), nil
	case "qwb_get_torrent_labels":
		categories, err := get("categories", nil)
		if err != nil {
			return nil, err
		}
		tags, err := get("tags", nil)
		if err != nil {
			return nil, err
		}
		byName := object(categories)
		labels := make([]row, 0, len(byName))
		for _, key := range slices.Sorted(maps.Keys(byName)) {
			labels = append(labels, row{"name": key, "savePath": object(byName[key])["savePath"]})
		}
		return row{"categories": labels, "tags": texts(tags)}, nil
	default:
		return torrentAction(name, in, post)
	}
}

func torrentAction(name string, in row, post func(string, url.Values) (any, error)) (any, error) {
	var hashes []string
	for _, raw := range texts(in["hashes"]) {
		hash := strings.ToLower(raw)
		if !hashPattern.MatchString(hash) {
			return nil, errors.New("Choose valid torrent hashes.")
		}
		if !slices.Contains(hashes, hash) {
			hashes = append(hashes, hash)
		}
	}
	if len(hashes) == 0 || len(hashes) > 100 {
		return nil, errors.New("Choose up to 100 torrent hashes.")
	}
	result := row{"accepted": true, "hashes": hashes}
	parameters := url.Values{"hashes": {strings.Join(hashes, "|")}}
	var action string
	control := func(value string) bool { return strings.ContainsFunc(value, unicode.IsControl) }
	switch name {
	case "qwb_control_torrents":
		action = asText(in["action"])
		if !slices.Contains([]string{"start", "stop", "recheck", "reannounce"}, action) {
			return nil, errors.New("Choose a torrent action.")
		}
		result["action"] = action
	case "qwb_set_torrent_category":
		action = "setCategory"
		category := asText(in["category"])
		if control(category) {
			return nil, errors.New("Invalid category.")
		}
		parameters.Set("category", category)
		result["category"] = category
	case "qwb_update_torrent_tags":
		switch in["action"] {
		case "add":
			action = "addTags"
		case "remove":
			action = "removeTags"
		default:
			return nil, errors.New("Choose a tag action.")
		}
		tags := texts(in["tags"])
		for i, tag := range tags {
			tags[i] = strings.TrimSpace(tag)
			if tags[i] == "" || control(tags[i]) || strings.ContainsRune(tags[i], ',') {
				return nil, errors.New("Tags cannot contain commas or control characters.")
			}
		}
		if len(tags) == 0 {
			return nil, errors.New("Choose at least one tag.")
		}
		parameters.Set("tags", strings.Join(tags, ","))
		result["action"], result["tags"] = in["action"], tags
	case "qwb_remove_torrents":
		action = "delete"
		parameters.Set("deleteFiles", "false")
		result["deleteFiles"] = false
	default:
		return nil, errors.New("Unknown QWB torrent tool.")
	}
	if _, err := post(action, parameters); err != nil {
		return nil, err
	}
	return result, nil
}

func filteredTorrents(in row, get func(string, url.Values) (any, error)) ([]row, error) {
	const batch = 500
	var result []row
	seen := make(map[string]bool)
	for offset := 0; ; offset += batch {
		value, err := get("info", url.Values{"limit": {"500"}, "offset": {strconv.Itoa(offset)}, "sort": {"hash"}})
		if err != nil {
			return nil, err
		}
		if _, ok := value.([]any); !ok {
			return nil, errors.New("qBittorrent returned an invalid torrent list.")
		}
		page := rows(value)
		before := len(seen)
		for _, item := range page {
			hash := asText(item["hash"])
			if seen[hash] {
				continue
			}
			seen[hash] = true
			t := torrentRow(item)
			if !contains(asText(t["name"])+"\n"+hash, in["search"]) || !sameFields(t, in, "category", "state") ||
				(in["tracker"] != nil && !strings.EqualFold(asText(t["tracker"]), strings.TrimSpace(asText(in["tracker"])))) ||
				(in["complete"] != nil && (count(t["progress"]) == 1) != (in["complete"] == true)) {
				continue
			}
			tags := texts(t["tags"])
			if in["tag"] == "" && len(tags) > 0 || asText(in["tag"]) != "" && !slices.Contains(tags, asText(in["tag"])) {
				continue
			}
			result = append(result, t)
		}
		if len(page) < batch {
			return result, nil
		}
		if len(seen) == before {
			return nil, errors.New("qBittorrent returned the same page twice while reading the torrent list.")
		}
	}
}

var torrentCounts = map[string]string{
	"selectedSizeBytes": "size", "totalSizeBytes": "total_size", "remainingBytes": "amount_left", "downloadedBytes": "downloaded",
	"uploadedBytes": "uploaded", "downloadSpeedBytesPerSecond": "dlspeed", "uploadSpeedBytesPerSecond": "upspeed",
	"connectedSeeds": "num_seeds", "connectedLeechers": "num_leechs", "ratio": "ratio",
}

func copyCounts(output, source row, keys map[string]string) {
	for out, in := range keys {
		output[out] = finite(source[in])
	}
}

func torrentRow(torrent row) row {
	result := fields(torrent, "hash", "name", "state", "progress")
	tags := []string{}
	for _, tag := range strings.Split(asText(torrent["tags"]), ",") {
		if tag = strings.TrimSpace(tag); tag != "" && !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	result["category"], result["tags"], result["tracker"] = asText(torrent["category"]), tags, hostname(torrent["tracker"])
	copyCounts(result, torrent, torrentCounts)
	result["etaSeconds"] = nil
	if n, ok := number(torrent["eta"]); ok && n < 8640000 {
		result["etaSeconds"] = finite(torrent["eta"])
	}
	result["addedAt"] = unixDate(torrent["added_on"])
	result["completedAt"] = unixDate(torrent["completion_on"])
	result["lastActivityAt"] = unixDate(torrent["last_activity"])
	return result
}

func unixDate(value any) any {
	if seconds := asInt64(value); seconds > 0 && seconds <= 253402300799 {
		return time.Unix(seconds, 0).UTC().Format("2006-01-02T15:04:05.000Z")
	}
	return nil
}

func hostname(raw any) any {
	parsed, err := url.Parse(asText(raw))
	if err != nil || parsed.Hostname() == "" {
		return nil
	}
	return strings.ToLower(parsed.Hostname())
}

func trackerRow(tracker row) row {
	raw := asText(tracker["url"])
	result := row{"hostname": hostname(raw), "discoveryProtocol": nil, "status": "unknown"}
	if protocol, ok := map[string]string{"** [DHT] **": "DHT", "** [PeX] **": "PeX", "** [LSD] **": "LSD"}[raw]; ok {
		result["discoveryProtocol"] = protocol
	}
	status := []string{"disabled", "not_contacted", "working", "updating", "not_working"}
	if _, ok := number(tracker["status"]); ok {
		if i := asInt(tracker["status"]); i >= 0 && i < len(status) {
			result["status"] = status[i]
		}
	}
	copyCounts(result, tracker, map[string]string{"tier": "tier", "peers": "num_peers", "seeds": "num_seeds",
		"leechers": "num_leeches", "completedDownloads": "num_downloaded"})
	return result
}

func summarize(torrents []row, in row) row {
	groupBy := textOr(in["groupBy"], "state")
	maxGroups := asInt(in["maxGroups"])
	if maxGroups < 1 || maxGroups > 100 {
		maxGroups = 25
	}
	total := newTotals()
	groups := make(map[string]row)
	for _, item := range torrents {
		addTotals(total, item)
		keys := []string{asText(item[groupBy])}
		if groupBy == "tag" && len(texts(item["tags"])) > 0 {
			keys = texts(item["tags"])
		}
		for _, key := range keys {
			value := groups[key]
			if value == nil {
				value = newTotals()
				value["value"] = nil
				if key != "" {
					value["value"] = key
				}
				groups[key] = value
			}
			addTotals(value, item)
		}
	}
	items := slices.Collect(maps.Values(groups))
	sortRows(items, "torrents", true, "value")
	return row{"totals": total, "groupBy": groupBy, "totalGroups": len(groups), "groups": items[:min(maxGroups, len(items))]}
}

var summaryMetrics = []string{"selectedSizeBytes", "totalSizeBytes", "remainingBytes", "downloadedBytes", "uploadedBytes",
	"downloadSpeedBytesPerSecond", "uploadSpeedBytesPerSecond"}

func newTotals() row {
	result := row{"torrents": 0, "complete": 0, "transferring": 0, "errors": 0}
	for _, key := range summaryMetrics {
		result[key] = int64(0)
	}
	return result
}

func addTotals(total, torrent row) {
	total["torrents"] = asInt(total["torrents"]) + 1
	if count(torrent["progress"]) == 1 {
		total["complete"] = asInt(total["complete"]) + 1
	}
	if count(torrent["downloadSpeedBytesPerSecond"]) > 0 || count(torrent["uploadSpeedBytesPerSecond"]) > 0 {
		total["transferring"] = asInt(total["transferring"]) + 1
	}
	if torrent["state"] == "error" || torrent["state"] == "missingFiles" {
		total["errors"] = asInt(total["errors"]) + 1
	}
	for _, key := range summaryMetrics {
		total[key] = asInt64(total[key]) + asInt64(torrent[key])
	}
}
