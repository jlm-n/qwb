package youtube

import (
	"bytes"
	"context"
	"encoding/json"
	"encoding/xml"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

type embedMetadata struct {
	Title  string `json:"title"`
	Author string `json:"author_name"`
}

type titleFeedEntry struct {
	ID        string `xml:"http://www.youtube.com/xml/schemas/2015 videoId"`
	Title     string `xml:"title"`
	Author    string `xml:"author>name"`
	Published string `xml:"published"`
}

type titleFeed struct {
	XMLName xml.Name         `xml:"http://www.w3.org/2005/Atom feed"`
	Title   string           `xml:"title"`
	Entries []titleFeedEntry `xml:"entry"`
}

// Flat playlist titles can already be localized by YouTube. Keep that listing
// for episode IDs, dates and artwork, and get display text from the feed or oEmbed.
func loadOriginalTitles(ctx context.Context, client *http.Client, sourceURL, kind string, result *ProbeResult) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	feed := fetchTitleFeed(ctx, client, sourceURL, kind, result.channelID)
	result.Title = strings.TrimSpace(feed.Title)
	byID := make(map[string]titleFeedEntry, len(feed.Entries))
	for _, entry := range feed.Entries {
		byID[entry.ID] = entry
	}
	for i := range result.Videos {
		video := &result.Videos[i]
		metadata := byID[video.ID]
		video.Title, video.Channel = strings.TrimSpace(metadata.Title), strings.TrimSpace(metadata.Author)
		if published, err := time.Parse(time.RFC3339, strings.TrimSpace(metadata.Published)); err == nil &&
			published.Unix() > 0 && published.Unix() < maxPublicationTimestamp {
			if video.PublishedTimestamp == 0 {
				video.PublishedTimestamp = published.Unix()
			}
			if video.AirDate == "" || video.DateApproximate {
				video.AirDate, video.DateApproximate = published.UTC().Format(time.DateOnly), false
			}
		}
	}
	var workers sync.WaitGroup
	if kind == "playlist" && result.Title == "" {
		workers.Go(func() {
			result.Title = fetchEmbedMetadata(ctx, client, sourceURL).Title
		})
	}
	const concurrency = 6
	for worker := range min(concurrency, len(result.Videos)) {
		workers.Go(func() {
			for i := worker; i < len(result.Videos) && ctx.Err() == nil; i += concurrency {
				video := &result.Videos[i]
				if video.Title == "" && videoID.MatchString(video.ID) {
					metadata := fetchEmbedMetadata(ctx, client, watchURL(video.ID))
					if metadata.Title == "" {
						metadata = fetchPrimaryVideoTitle(ctx, client, video.ID)
					}
					video.Title, video.Channel = metadata.Title, metadata.Author
				}
			}
		})
	}
	workers.Wait()
	if kind == "channel" && result.Title == "" {
		for _, video := range result.Videos {
			if video.Channel != "" {
				result.Title = video.Channel
				break
			}
		}
	}
}

func fetchTitleFeed(ctx context.Context, client *http.Client, sourceURL, kind, channel string) titleFeed {
	query := url.Values{}
	if kind == "playlist" {
		source, err := url.Parse(sourceURL)
		if err != nil {
			return titleFeed{}
		}
		query.Set("playlist_id", source.Query().Get("list"))
	} else if len(channel) == 24 && strings.HasPrefix(channel, "UC") && channelID.MatchString(channel) {
		query.Set("channel_id", channel)
	} else {
		return titleFeed{}
	}
	response := fetchYouTubeMetadata(ctx, client, "/feeds/videos.xml", query)
	if response == nil {
		return titleFeed{}
	}
	defer response.Close()
	var feed titleFeed
	if err := xml.NewDecoder(io.LimitReader(response, 1<<20)).Decode(&feed); err != nil {
		return titleFeed{}
	}
	return feed
}

func fetchEmbedMetadata(ctx context.Context, client *http.Client, target string) embedMetadata {
	query := url.Values{"url": {target}, "format": {"json"}}
	response := fetchYouTubeMetadata(ctx, client, "/oembed", query)
	if response == nil {
		return embedMetadata{}
	}
	defer response.Close()
	var metadata embedMetadata
	if err := json.NewDecoder(io.LimitReader(response, 32<<10)).Decode(&metadata); err != nil {
		return embedMetadata{}
	}
	metadata.Title = strings.TrimSpace(metadata.Title)
	metadata.Author = strings.TrimSpace(metadata.Author)
	return metadata
}

// oEmbed does not cover every video. Read only the watch player's primary title.
func fetchPrimaryVideoTitle(ctx context.Context, client *http.Client, id string) embedMetadata {
	response := fetchYouTubeMetadata(ctx, client, "/watch", url.Values{"v": {id}})
	if response == nil {
		return embedMetadata{}
	}
	defer response.Close()
	page, err := io.ReadAll(io.LimitReader(response, 4<<20))
	if err != nil {
		return embedMetadata{}
	}
	_, player, found := bytes.Cut(page, []byte("var ytInitialPlayerResponse ="))
	if !found {
		return embedMetadata{}
	}
	var result struct {
		VideoDetails struct {
			ID     string `json:"videoId"`
			Title  string `json:"title"`
			Author string `json:"author"`
		} `json:"videoDetails"`
	}
	if err := json.NewDecoder(bytes.NewReader(player)).Decode(&result); err != nil || result.VideoDetails.ID != id {
		return embedMetadata{}
	}
	return embedMetadata{Title: strings.TrimSpace(result.VideoDetails.Title), Author: strings.TrimSpace(result.VideoDetails.Author)}
}

func fetchYouTubeMetadata(ctx context.Context, client *http.Client, path string, query url.Values) io.ReadCloser {
	endpoint := url.URL{Scheme: "https", Host: "www.youtube.com", Path: path, RawQuery: query.Encode()}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil
	}
	response, err := client.Do(request)
	if err != nil {
		return nil
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		return nil
	}
	return response.Body
}
