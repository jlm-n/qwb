package downloadqueue

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
)

func TestSharedQueueRoutesEachJobToItsProvider(t *testing.T) {
	_, queue := openTestQueue(t, filepath.Join(t.TempDir(), "queue.sqlite"))
	youtube := enqueueTestJob(t, queue, "youtube", "same-id")
	patreon := enqueueTestJob(t, queue, "patreon", "same-id")
	var cancelledYouTube, retriedPatreon bool
	available := func() bool { return true }
	handler := queue.Handler(map[string]Provider{
		"youtube": {Available: available, Cancel: func(_ context.Context, _ *sql.Tx, job Job) error {
			cancelledYouTube = job.ID == youtube.ID
			return nil
		}},
		"patreon": {Available: available, Retry: func(ctx context.Context, job Job) (Job, error) {
			retriedPatreon = job.ID == patreon.ID
			job.Attempt = 0
			return queue.Enqueue(ctx, job)
		}},
	})
	call := func(method, path, body string, status int) *httptest.ResponseRecorder {
		t.Helper()
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, httptest.NewRequestWithContext(t.Context(), method, APIPath+path, strings.NewReader(body)))
		if w.Code != status {
			t.Fatalf("%s %s returned HTTP %d: %s", method, path, w.Code, w.Body)
		}
		return w
	}
	var initial struct{ Jobs []Job }
	if err := json.Unmarshal(call(http.MethodGet, "/queue", "", 200).Body.Bytes(), &initial); err != nil || len(initial.Jobs) != 2 {
		t.Fatalf("providers did not share the queue: %+v, %v", initial, err)
	}
	call(http.MethodPost, fmt.Sprintf("/jobs/%d/cancel", youtube.ID), "", 200)
	call(http.MethodPost, fmt.Sprintf("/jobs/%d/cancel", patreon.ID), "", 200)
	var retry Job
	if err := json.Unmarshal(call(http.MethodPost, fmt.Sprintf("/jobs/%d/retry", patreon.ID), "", 202).Body.Bytes(), &retry); err != nil ||
		retry.ID == patreon.ID || retry.Provider != "patreon" || !cancelledYouTube || !retriedPatreon {
		t.Fatalf("shared controls selected the wrong provider: %+v, %v", retry, err)
	}
}
