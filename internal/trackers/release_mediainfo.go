package trackers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
)

func (streams releaseStreams) mediaInfo() ReleaseMediaInfo {
	return ReleaseMediaInfo{
		Available:       streams.audio != nil || streams.subtitles != nil,
		AudioTrackCount: streams.audio, SubtitleLanguages: streams.subtitles,
	}
}

func (service *Service) ReleaseMediaInfo(ctx context.Context, release Candidate) (ReleaseMediaInfo, error) {
	if !release.MediaInfoAvailable {
		return ReleaseMediaInfo{}, nil
	}
	if service.c411 != nil && release.Tracker == c411Name {
		return service.c411ReleaseMediaInfo(ctx, release)
	}
	if release.unit3DID > 0 {
		for _, site := range service.sites {
			if site.name == release.Tracker {
				return service.unit3DReleaseMediaInfo(ctx, site, release.unit3DID)
			}
		}
	}
	return ReleaseMediaInfo{}, nil
}

func (service *Service) unit3DReleaseMediaInfo(ctx context.Context, site *site, id int64) (ReleaseMediaInfo, error) {
	address := site.base.ResolveReference(&url.URL{Path: "api/torrents/" + strconv.FormatInt(id, 10)})
	response, err := service.fetch(ctx, site, address, "application/json")
	if err != nil {
		return ReleaseMediaInfo{}, err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
		return ReleaseMediaInfo{}, nil
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return ReleaseMediaInfo{}, &requestError{status, fmt.Sprintf("Tracker returned HTTP %d.", status)}
	}
	body, err := readResponse(response, maxSearchBytes)
	if err != nil {
		return ReleaseMediaInfo{}, err
	}
	var document struct {
		Attributes map[string]json.RawMessage
		Data       struct{ Attributes map[string]json.RawMessage }
	}
	if err := json.Unmarshal(body, &document); err != nil {
		return ReleaseMediaInfo{}, errors.New("The tracker returned invalid release details.")
	}
	attributes := document.Attributes
	if attributes == nil {
		attributes = document.Data.Attributes
	}
	if attributes == nil {
		return ReleaseMediaInfo{}, errors.New("The tracker returned invalid release details.")
	}
	return readUnit3DStreams(attributes).mediaInfo(), nil
}
