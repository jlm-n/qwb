package qbittorrent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"
)

const (
	mainDataPath         = "/api/v2/sync/maindata"
	addTorrentPath       = "/api/v2/torrents/add"
	exportTorrentPath    = "/api/v2/torrents/export"
	maxFormBytes         = 1 << 20
	maxTorrentUpload     = 64 << 20
	maxProxyResponseSize = 64 << 20
)

type operation struct {
	method string
	write  bool
}

// Match the handlers used by the browser. Some read endpoints accept a POST form.
var browserOperations = map[string]operation{
	mainDataPath:                              {method: http.MethodGet},
	"/api/v2/sync/torrentPeers":               {method: http.MethodPost},
	"/api/v2/app/networkInterfaceAddressList": {method: http.MethodGet},
	"/api/v2/app/networkInterfaceList":        {method: http.MethodGet},
	"/api/v2/app/preferences":                 {method: http.MethodGet},
	"/api/v2/app/sendTestEmail":               {method: http.MethodPost, write: true},
	"/api/v2/app/setPreferences":              {method: http.MethodPost, write: true},
	"/api/v2/log/main":                        {method: http.MethodGet},
	addTorrentPath:                            {method: http.MethodPost, write: true},
	"/api/v2/torrents/addTags":                {method: http.MethodPost, write: true},
	"/api/v2/torrents/bottomPrio":             {method: http.MethodPost, write: true},
	"/api/v2/torrents/categories":             {method: http.MethodGet},
	"/api/v2/torrents/decreasePrio":           {method: http.MethodPost, write: true},
	"/api/v2/torrents/delete":                 {method: http.MethodPost, write: true},
	exportTorrentPath:                         {method: http.MethodGet},
	"/api/v2/torrents/filePrio":               {method: http.MethodPost, write: true},
	"/api/v2/torrents/files":                  {method: http.MethodPost},
	"/api/v2/torrents/info":                   {method: http.MethodGet},
	"/api/v2/torrents/increasePrio":           {method: http.MethodPost, write: true},
	"/api/v2/torrents/pieceStates":            {method: http.MethodPost},
	"/api/v2/torrents/properties":             {method: http.MethodPost},
	"/api/v2/torrents/reannounce":             {method: http.MethodPost, write: true},
	"/api/v2/torrents/recheck":                {method: http.MethodPost, write: true},
	"/api/v2/torrents/removeTags":             {method: http.MethodPost, write: true},
	"/api/v2/torrents/rename":                 {method: http.MethodPost, write: true},
	"/api/v2/torrents/renameFile":             {method: http.MethodPost, write: true},
	"/api/v2/torrents/renameFolder":           {method: http.MethodPost, write: true},
	"/api/v2/torrents/setCategory":            {method: http.MethodPost, write: true},
	"/api/v2/torrents/setForceStart":          {method: http.MethodPost, write: true},
	"/api/v2/torrents/setLocation":            {method: http.MethodPost, write: true},
	"/api/v2/torrents/start":                  {method: http.MethodPost, write: true},
	"/api/v2/torrents/stop":                   {method: http.MethodPost, write: true},
	"/api/v2/torrents/tags":                   {method: http.MethodGet},
	"/api/v2/torrents/topPrio":                {method: http.MethodPost, write: true},
	"/api/v2/torrents/trackers":               {method: http.MethodPost},
}

// IsWrite reports whether an allowed frontend request changes qBittorrent state.
func IsWrite(method, path string) bool {
	op := browserOperations[path]
	return op.method == method && op.write
}

// Handler serves qBittorrent operations for an authenticated frontend. Its caller
// is responsible for authenticating requests and authorizing writes.
func (client *Client) Handler(ctx context.Context, interval time.Duration) http.Handler {
	return client.liveHandler(newBrowserSync(ctx, client, interval))
}

func (client *Client) liveHandler(live *browserSync) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		op, allowed := browserOperations[r.URL.Path]
		if !allowed || r.URL.EscapedPath() != r.URL.Path {
			http.NotFound(w, r)
			return
		}
		if r.Method != op.method {
			w.Header().Set("Allow", op.method)
			writeAPIError(w, http.StatusMethodNotAllowed, "Method not allowed.")
			return
		}
		if r.URL.Path == mainDataPath {
			live.ServeHTTP(w, r)
			return
		}
		live.noteActivity()
		client.proxy(w, r, op)
	})
}

func (client *Client) proxy(w http.ResponseWriter, r *http.Request, op operation) {
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		writeAPIError(w, http.StatusBadRequest, "Invalid qBittorrent request query.")
		return
	}
	endpoint := client.baseURL + r.URL.Path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	var body io.Reader
	if r.Method == http.MethodPost {
		contents, ok := readProxyBody(w, r)
		if !ok {
			return
		}
		body = bytes.NewReader(contents)
	}
	upstreamRequest, err := http.NewRequestWithContext(r.Context(), r.Method, endpoint, body)
	if err != nil {
		writeAPIError(w, http.StatusBadGateway, "Could not reach qBittorrent.")
		return
	}
	upstreamRequest.Header.Set("Authorization", "Bearer "+client.token)
	if body != nil && r.Header.Get("Content-Type") != "" {
		upstreamRequest.Header.Set("Content-Type", r.Header.Get("Content-Type"))
	}

	response, err := client.httpClient.Do(upstreamRequest)
	if err != nil {
		if r.Context().Err() == nil {
			writeAPIError(w, http.StatusBadGateway, "Could not reach qBittorrent.")
		}
		return
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		status := response.StatusCode
		if status < http.StatusBadRequest || status >= http.StatusInternalServerError || status == http.StatusUnauthorized {
			status = http.StatusBadGateway
		}
		writeAPIError(w, status, fmt.Sprintf("qBittorrent request failed (HTTP %d).", response.StatusCode))
		return
	}

	if response.ContentLength > maxProxyResponseSize {
		writeAPIError(w, http.StatusBadGateway, "qBittorrent response exceeds the size limit.")
		return
	}
	contents, err := io.ReadAll(io.LimitReader(response.Body, maxProxyResponseSize+1))
	if err != nil || len(contents) > maxProxyResponseSize {
		writeAPIError(w, http.StatusBadGateway, "Could not read the qBittorrent response.")
		return
	}
	writeProxyResponse(w, r.URL.Path, op, response, contents)
}

func readProxyBody(w http.ResponseWriter, r *http.Request) ([]byte, bool) {
	limit := int64(maxFormBytes)
	if r.URL.Path == addTorrentPath {
		limit = maxTorrentUpload
	}
	if r.ContentLength > limit {
		writeAPIError(w, http.StatusRequestEntityTooLarge, "qBittorrent request exceeds the size limit.")
		return nil, false
	}
	if r.Body == nil || r.Body == http.NoBody {
		return nil, true
	}
	body := http.MaxBytesReader(w, r.Body, limit)
	defer body.Close()
	contents, err := io.ReadAll(body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeAPIError(w, http.StatusRequestEntityTooLarge, "qBittorrent request exceeds the size limit.")
		} else {
			writeAPIError(w, http.StatusBadRequest, "Could not read the qBittorrent request.")
		}
		return nil, false
	}
	if len(contents) > 0 {
		kind, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || (kind != "application/x-www-form-urlencoded" && (r.URL.Path != addTorrentPath || kind != "multipart/form-data")) {
			writeAPIError(w, http.StatusUnsupportedMediaType, "Expected a qBittorrent form request.")
			return nil, false
		}
	}
	return contents, true
}

func writeProxyResponse(w http.ResponseWriter, route string, op operation, upstream *http.Response, contents []byte) {
	contentType := "application/json"
	switch {
	case route == exportTorrentPath:
		contentType = "application/x-bittorrent"
		disposition := "attachment"
		_, params, _ := mime.ParseMediaType(upstream.Header.Get("Content-Disposition"))
		filename := path.Base(strings.ReplaceAll(params["filename"], "\\", "/"))
		if strings.EqualFold(path.Ext(filename), ".torrent") {
			if formatted := mime.FormatMediaType("attachment", map[string]string{"filename": filename}); formatted != "" {
				disposition = formatted
			}
		}
		w.Header().Set("Content-Disposition", disposition)
	case op.write:
		contentType = "text/plain; charset=utf-8"
	}
	if date, err := http.ParseTime(upstream.Header.Get("Date")); err == nil {
		w.Header().Set("Date", date.UTC().Format(http.TimeFormat))
	}
	w.Header().Set("Content-Type", contentType)
	w.WriteHeader(upstream.StatusCode)
	_, _ = w.Write(contents)
}

func writeAPIError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
}
