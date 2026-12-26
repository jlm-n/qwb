package qbittorrent

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type liveTransport func(*http.Request) (*http.Response, error)

func (transport liveTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func TestLiveSharesCursorAndKeepsSearchOnIdleCadence(t *testing.T) {
	polls := make(chan string, 8)
	client := Client{baseURL: "http://qwb-fixture", httpClient: &http.Client{Transport: liveTransport(func(r *http.Request) (*http.Response, error) {
		rid := r.URL.Query().Get("rid")
		select {
		case polls <- rid:
		default:
		}
		payload := `{"rid":1}`
		if rid == "0" {
			payload = `{"rid":1,"full_update":true,"torrents":{}}`
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(payload))}, nil
	})}}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	live := client.Live(ctx, LiveOptions{Interval: 25 * time.Millisecond, IdleInterval: 500 * time.Millisecond, ActiveWindow: 250 * time.Millisecond})
	defer live.Close()
	wait := func(want string) {
		t.Helper()
		select {
		case got := <-polls:
			if got != want {
				t.Errorf("upstream RID %s, expected %s", got, want)
			}
		case <-ctx.Done():
			t.Fatal("expected qBittorrent poll")
		}
	}
	wait("0")
	select {
	case rid := <-polls:
		t.Fatalf("idle sampler ran early with RID %s", rid)
	case <-time.After(60 * time.Millisecond):
	}
	if _, err := live.Snapshot(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case rid := <-polls:
		t.Fatalf("reading the snapshot caused an idle poll with RID %s", rid)
	default:
	}
	w := httptest.NewRecorder()
	live.Handler().ServeHTTP(w, httptest.NewRequest(http.MethodGet, mainDataPath+"?rid=0", nil))
	if w.Code != 200 || !strings.Contains(w.Body.String(), "full_update") {
		t.Fatalf("browser did not receive cached full state: %d", w.Code)
	}
	wait("1")
	wait("1")
}
