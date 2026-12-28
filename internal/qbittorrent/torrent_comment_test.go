package qbittorrent

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestTorrentCommentReadsOnlySelectedTorrentProperties(t *testing.T) {
	var requests atomic.Int32
	hash := strings.Repeat("A", 40)
	comment := "https://tracker.example/torrents/34\nhttps://www.themoviedb.org/movie/123"
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method != http.MethodPost || r.URL.RequestURI() != "/wrapped/qbit/api/v2/torrents/properties" {
			t.Errorf("unexpected properties request: %s %s", r.Method, r.URL.RequestURI())
		}
		if err := r.ParseForm(); err != nil || r.PostForm.Get("hash") != strings.ToLower(hash) || r.Header.Get("Authorization") != "Bearer fixture-api-token" {
			t.Errorf("expected the selected torrent hash and API token, form error %v", err)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"comment": comment, "seeds": 12})
	}))
	defer upstream.Close()
	client, err := NewClient(upstream.URL+"/wrapped/qbit", "fixture-api-token")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.TorrentComment(context.Background(), "fixture../properties"); err == nil {
		t.Fatal("an invalid hash was accepted")
	}
	if _, err := client.TorrentComment(context.Background(), strings.Repeat("0", 40)); err == nil {
		t.Fatal("an all-zero hash was accepted")
	}
	actual, err := client.TorrentComment(context.Background(), hash)
	if err != nil || actual != comment || requests.Load() != 1 {
		t.Fatalf("expected one properties request and its original comment, got %q and %v (%d requests)", actual, err, requests.Load())
	}
}
