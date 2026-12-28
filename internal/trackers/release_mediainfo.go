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
	row, err := service.unit3DRelease(ctx, site, id)
	return readUnit3DStreams(row.Attributes).mediaInfo(), err
}

func (service *Service) unit3DRelease(ctx context.Context, site *site, id int64) (item, error) {
	address := site.base.ResolveReference(&url.URL{Path: "api/torrents/" + strconv.FormatInt(id, 10)})
	response, err := service.fetch(ctx, site, address, "application/json")
	if err != nil {
		return item{}, err
	}
	defer response.Body.Close()
	status := response.StatusCode
	if status == http.StatusNotFound || status == http.StatusMethodNotAllowed {
		return item{}, nil
	}
	if status < http.StatusOK || status >= http.StatusMultipleChoices {
		return item{}, &requestError{status, fmt.Sprintf("Tracker returned HTTP %d.", status)}
	}
	body, err := readResponse(response, maxSearchBytes)
	if err != nil {
		return item{}, err
	}
	var document struct {
		item
		Data item
	}
	if err := json.Unmarshal(body, &document); err != nil {
		return item{}, errors.New("The tracker returned invalid release details.")
	}
	if document.Attributes != nil {
		return document.item, nil
	}
	if document.Data.Attributes == nil {
		return item{}, errors.New("The tracker returned invalid release details.")
	}
	return document.Data, nil
}
