package trackers

import (
	"context"
	"encoding/base32"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
)

const (
	requestTimeout           = 12 * time.Second
	maxSearchBytes           = 4 << 20
	maxTorrentBytes          = 8 << 20
	maxPages                 = 20
	maxReleaseLabelBytes     = 128
	defaultSearchPageSize    = 10
	providerSearchPageSize   = 100
	providerFallbackPageSize = 25
)

var (
	blockedEscape        = regexp.MustCompile(`(?i)%(?:25|2e|2f|5c)`)
	cursorPattern        = regexp.MustCompile(`^[A-Za-z0-9_=-]+$`)
	torrentDetails       = regexp.MustCompile(`^torrents?/\d+/?$`)
	errResponseSizeLimit = errors.New("The tracker response exceeded its size limit.")
)

type pagePosition struct {
	page   int
	count  int
	cursor string
}

type unit3DQuery struct {
	criteria   Criteria
	name       string
	categoryID int64
	perPage    int
}

type item struct {
	ID            json.RawMessage
	InfoHash      json.RawMessage `json:"info_hash"`
	CamelInfoHash json.RawMessage `json:"infoHash"`
	Attributes    map[string]json.RawMessage
}

type unit3DResult struct {
	items      []item
	next       *pagePosition
	incomplete bool
}

type requestError struct {
	status  int
	message string
}

func (err *requestError) Error() string { return err.message }

func (err *requestError) HTTPStatus() int { return err.status }

func invalidPath(address *url.URL) bool {
	return strings.ContainsRune(address.Path, '\\') || blockedEscape.MatchString(address.EscapedPath())
}

func resolveTrackerURL(site *site, source *url.URL, value string) *url.URL {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	address, err := source.Parse(strings.TrimSpace(value))
	if err != nil || address.Opaque != "" || address.User != nil ||
		!strings.EqualFold(address.Scheme, site.base.Scheme) || !strings.EqualFold(address.Host, site.base.Host) ||
		!strings.HasPrefix(address.Path, site.base.Path) || invalidPath(address) {
		return nil
	}
	address.Fragment = ""
	address.RawFragment = ""
	return address
}

func (query unit3DQuery) url(site *site, position pagePosition) *url.URL {
	address := site.base.ResolveReference(&url.URL{Path: "api/torrents/filter"})
	perPage := query.perPage
	if perPage == 0 {
		perPage = defaultSearchPageSize
	}
	parameters := url.Values{
		"perPage": {strconv.Itoa(perPage)}, "sortField": {"times_completed"}, "sortDirection": {"desc"},
	}
	if query.name != "" {
		parameters.Set("name", query.name)
	}
	setInteger := func(key string, value int64) {
		if value > 0 {
			parameters.Set(key, strconv.FormatInt(value, 10))
		}
	}
	setInteger("tmdbId", query.criteria.TMDBID)
	setInteger("tvdbId", query.criteria.TVDBID)
	setInteger("categories[]", query.categoryID)
	if query.criteria.IMDBID != "" {
		parameters.Set("imdbId", strings.TrimLeft(query.criteria.IMDBID[2:], "0"))
	}
	if query.criteria.Season != nil {
		parameters.Set("seasonNumber", strconv.Itoa(*query.criteria.Season))
	}
	if query.criteria.Episode != nil {
		parameters.Set("episodeNumber", strconv.Itoa(*query.criteria.Episode))
	}
	if position.cursor != "" {
		parameters.Set("cursor", position.cursor)
	} else if position.page > 1 {
		parameters.Set("page", strconv.Itoa(position.page))
	}
	address.RawQuery = parameters.Encode()
	return address
}

func nextPosition(site *site, current *url.URL, value string, position pagePosition) *pagePosition {
	next := resolveTrackerURL(site, current, value)
	if next == nil || next.Path != current.Path || position.count >= maxPages {
		return nil
	}
	parameters, err := url.ParseQuery(next.RawQuery)
	if err != nil {
		return nil
	}
	if page, err := strconv.Atoi(parameters.Get("page")); err == nil && position.cursor == "" && page == position.page+1 {
		return &pagePosition{page: page, count: position.count + 1}
	}
	cursor := parameters.Get("cursor")
	if cursor != "" && cursor != position.cursor && len(cursor) <= 2048 && cursorPattern.MatchString(cursor) {
		return &pagePosition{cursor: cursor, count: position.count + 1}
	}
	return nil
}

func (service *Service) filter(ctx context.Context, site *site, query unit3DQuery, position pagePosition) (unit3DResult, error) {
	address := query.url(site, position)
	mode := "name"
	if query.criteria.hasID() {
		mode = "provider-id"
		if query.name != "" {
			mode = "provider-id-and-name"
		}
	}
	started := time.Now()
	service.logger.InfoContext(ctx, "Tracker request", "search", traceID(ctx), "tracker", site.name, "mode", mode,
		"page", position.count, "criteria", query.criteria)
	response, err := service.fetch(ctx, site, address, "application/json")
	if err != nil {
		service.logger.WarnContext(ctx, "Tracker request failed", "search", traceID(ctx), "tracker", site.name, "reason", err.Error())
		return unit3DResult{}, err
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		service.logger.WarnContext(ctx, "Tracker request failed", "search", traceID(ctx), "tracker", site.name, "status", response.StatusCode)
		return unit3DResult{}, &requestError{response.StatusCode, fmt.Sprintf("Tracker returned HTTP %d.", response.StatusCode)}
	}
	body, err := readResponse(response, maxSearchBytes)
	if err != nil {
		return unit3DResult{}, err
	}
	var document struct {
		Data  []json.RawMessage
		Links struct{ Next json.RawMessage }
	}
	if err := json.Unmarshal(body, &document); err != nil || document.Data == nil {
		return unit3DResult{}, errors.New("The tracker returned an invalid result list.")
	}
	items := make([]item, 0, len(document.Data))
	for _, raw := range document.Data {
		var row item
		if err := json.Unmarshal(raw, &row); err == nil && row.Attributes != nil {
			items = append(items, row)
		}
	}
	rawNext := readString(document.Links.Next)
	next := nextPosition(site, address, rawNext, position)
	service.logger.InfoContext(ctx, "Tracker response", "search", traceID(ctx), "tracker", site.name,
		"received", len(document.Data), "hasMore", next != nil, "duration", time.Since(started))
	return unit3DResult{items: items, next: next, incomplete: rawNext != "" && next == nil}, nil
}

func (service *Service) fetch(ctx context.Context, site *site, address *url.URL, accept string) (*http.Response, error) {
	site.mu.Lock()
	retryAt := site.retryAt
	site.mu.Unlock()
	if wait := time.Until(retryAt); wait > 0 {
		return nil, rateLimit(wait)
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address.String(), nil)
	if err != nil {
		return nil, errors.New("The tracker request could not be created.")
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("Authorization", "Bearer "+site.token)
	response, err := service.client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, errors.New("The tracker request timed out.")
		}
		return nil, errors.New("The tracker could not be reached.")
	}
	if response.StatusCode == http.StatusTooManyRequests {
		_ = response.Body.Close()
		wait := retryDelay(response.Header.Get("Retry-After"), time.Now())
		site.mu.Lock()
		site.retryAt = time.Now().Add(wait)
		site.mu.Unlock()
		return nil, rateLimit(wait)
	}
	return response, nil
}

func retryDelay(value string, now time.Time) time.Duration {
	if seconds, err := strconv.ParseUint(value, 10, 64); err == nil {
		return time.Duration(min(seconds, 86_400)) * time.Second
	}
	if date, err := http.ParseTime(value); err == nil {
		return max(0, min(time.Hour*24, date.Sub(now)))
	}
	return time.Minute
}

func rateLimit(wait time.Duration) error {
	seconds := max(1, (wait+time.Second-1)/time.Second)
	return &requestError{http.StatusTooManyRequests, fmt.Sprintf("Tracker rate limit reached. Try again in %d seconds.", seconds)}
}

func readResponse(response *http.Response, limit int64) ([]byte, error) {
	if response.ContentLength > limit {
		return nil, errResponseSizeLimit
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if int64(len(data)) > limit {
		return nil, errResponseSizeLimit
	}
	if err != nil {
		return nil, errors.New("The tracker response could not be read.")
	}
	return data, nil
}

func readString(raw json.RawMessage) string {
	var value string
	if len(raw) > 0 && raw[0] == '"' && json.Unmarshal(raw, &value) == nil {
		return strings.TrimSpace(value)
	}
	return ""
}

func readReleaseLabel(raw json.RawMessage) string {
	label := readString(raw)
	if len(label) > maxReleaseLabelBytes || !strings.ContainsFunc(label, unicode.IsLetter) ||
		strings.ContainsFunc(label, func(r rune) bool { return unicode.IsControl(r) || unicode.Is(unicode.Cf, r) }) {
		return ""
	}
	return label
}

func readInteger(raw json.RawMessage) *int64 {
	value := string(raw)
	if len(raw) > 0 && raw[0] == '"' {
		value = readString(raw)
	}
	integer, err := strconv.ParseInt(value, 10, 64)
	if err != nil || integer < 0 || integer > 9_007_199_254_740_991 {
		return nil
	}
	return &integer
}

func positive(raw json.RawMessage) int64 {
	if integer := readInteger(raw); integer != nil {
		return *integer
	}
	return 0
}

func itemURL(site *site, item item) *string {
	details := resolveTrackerURL(site, site.base, readString(item.Attributes["details_link"]))
	if details == nil || !torrentDetails.MatchString(strings.TrimPrefix(details.Path, site.base.Path)) {
		id := positive(item.ID)
		if id == 0 {
			return nil
		}
		details = site.base.ResolveReference(&url.URL{Path: "torrents/" + strconv.FormatInt(id, 10)})
	}
	details.RawQuery = ""
	details.ForceQuery = false
	value := details.String()
	return &value
}

func candidate(site *site, item item) (Candidate, bool) {
	attributes := item.Attributes
	name := readString(attributes["name"])
	download := resolveTrackerURL(site, site.base, readString(attributes["download_link"]))
	if name == "" || download == nil {
		return Candidate{}, false
	}
	streams := readUnit3DStreams(attributes)
	id := positive(item.ID)
	return Candidate{
		Tracker: site.name, Name: name, TMDBID: unit3DTMDBID(attributes), DetailsURL: itemURL(site, item), DownloadURL: download.String(),
		ReleaseType: readReleaseLabel(attributes["type"]), Resolution: readReleaseLabel(attributes["resolution"]),
		AudioTrackCount: streams.audio, SubtitleLanguages: streams.subtitles,
		MediaInfoAvailable: id > 0 && streams.audio == nil && streams.subtitles == nil, unit3DID: id,
		Size: readInteger(attributes["size"]), Seeders: readInteger(attributes["seeders"]),
		Completed: readInteger(attributes["times_completed"]), InfoHash: itemHash(item),
	}, true
}

func unit3DTMDBID(attributes map[string]json.RawMessage) int64 {
	var id int64
	for _, field := range []string{"tmdb_id", "tmdb_movie_id", "tmdb_tv_id"} {
		value := positive(attributes[field])
		if value == 0 {
			continue
		}
		if id != 0 && value != id {
			return 0
		}
		id = value
	}
	return id
}

func itemHash(row item) string {
	attributes := row.Attributes
	for _, value := range []json.RawMessage{attributes["info_hash"], attributes["infoHash"], row.InfoHash, row.CamelInfoHash} {
		if hash := canonicalHash(readString(value)); hash != "" {
			return hash
		}
	}
	magnet, err := url.Parse(readString(attributes["magnet_link"]))
	if err == nil && strings.EqualFold(magnet.Scheme, "magnet") {
		for _, urn := range magnet.Query()["xt"] {
			lower := strings.ToLower(urn)
			switch {
			case strings.HasPrefix(lower, "urn:btih:"):
				if hash := canonicalHash(urn[len("urn:btih:"):]); hash != "" {
					return hash
				}
			case strings.HasPrefix(lower, "urn:btmh:1220") && len(lower) == len("urn:btmh:1220")+64:
				if hash := canonicalHash(lower[len("urn:btmh:1220"):]); hash != "" {
					return hash
				}
			}
		}
	}
	return ""
}

func canonicalHash(value string) string {
	switch len(value) {
	case 32:
		bytes, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(strings.ToUpper(value))
		if err == nil {
			return hex.EncodeToString(bytes)
		}
	case 40, 64:
		if _, err := hex.DecodeString(value); err == nil {
			return strings.ToLower(value)
		}
	}
	return ""
}

func (service *Service) Download(ctx context.Context, release Candidate) ([]byte, error) {
	if service.c411 != nil && release.Tracker == c411Name {
		return service.c411.Download(ctx, release.DownloadURL)
	}
	if service.animez != nil && release.Tracker == animeZName {
		return service.animez.Download(ctx, release.DownloadURL)
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	for _, site := range service.sites {
		if site.name != release.Tracker {
			continue
		}
		address := resolveTrackerURL(site, site.base, release.DownloadURL)
		if address == nil {
			return nil, errors.New("The torrent download is outside the configured tracker.")
		}
		return service.download(ctx, site, address)
	}
	return nil, errors.New("The tracker is no longer configured.")
}

func (service *Service) download(ctx context.Context, site *site, address *url.URL) ([]byte, error) {
	for count := 0; count <= 3; count++ {
		response, err := service.fetch(ctx, site, address, "application/x-bittorrent")
		if err != nil {
			return nil, err
		}
		switch response.StatusCode {
		case 301, 302, 303, 307, 308:
			_ = response.Body.Close()
			address = resolveTrackerURL(site, address, response.Header.Get("Location"))
			if address == nil {
				return nil, errors.New("The torrent download redirected outside the configured tracker.")
			}
		default:
			if response.StatusCode < 200 || response.StatusCode >= 300 {
				_ = response.Body.Close()
				return nil, fmt.Errorf("The torrent download returned HTTP %d.", response.StatusCode)
			}
			body, err := readResponse(response, maxTorrentBytes)
			_ = response.Body.Close()
			if err != nil {
				return nil, err
			}
			if len(body) < 2 || body[0] != 'd' || body[len(body)-1] != 'e' {
				return nil, errors.New("The tracker returned an invalid torrent file.")
			}
			return body, nil
		}
	}
	return nil, errors.New("The torrent download redirected too many times.")
}
