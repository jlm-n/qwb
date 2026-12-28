package downloadqueue

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	_ "modernc.org/sqlite"
)

func openTestQueue(t *testing.T, path string) (*sql.DB, *Queue) {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+path+"?_pragma=busy_timeout(5000)")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	db.SetMaxOpenConns(4)
	queue, err := Open(db)
	if err != nil {
		t.Fatal(err)
	}
	return db, queue
}

func enqueueTestJob(t *testing.T, queue *Queue, provider, item string) Job {
	t.Helper()
	job, err := queue.Enqueue(t.Context(), Job{Provider: provider, SourceKey: "source-1", ItemID: item,
		Title: "Fixture", MaxAttempts: 3, Payload: json.RawMessage(`{"internal":true}`)})
	if err != nil {
		t.Fatal(err)
	}
	return job
}

func TestQueuePersistsRetriesPauseAndInterruptedAttempts(t *testing.T) {
	ctx := t.Context()
	path := filepath.Join(t.TempDir(), "queue.sqlite")
	db, queue := openTestQueue(t, path)
	retrying := enqueueTestJob(t, queue, "youtube", "retrying")
	interrupted := enqueueTestJob(t, queue, "other", "interrupted")
	now := time.Now().UTC().Truncate(time.Millisecond)
	retryAt := now.Add(time.Minute)
	if job, err := queue.ClaimFor(ctx, now, "youtube"); err != nil || job.ID != retrying.ID || job.Attempt != 1 {
		t.Fatalf("initial claim: %+v, %v", job, err)
	}
	if err := queue.Finish(ctx, retrying.ID, Outcome{Status: Retrying, Error: "temporary failure", RetryAt: &retryAt}); err != nil {
		t.Fatal(err)
	}
	if job, err := queue.Claim(ctx, now); err != nil || job.ID != interrupted.ID {
		t.Fatalf("claim before restart: %+v, %v", job, err)
	}
	if err := queue.SetPaused(ctx, true); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	_, queue = openTestQueue(t, path)
	if paused, err := queue.Paused(ctx); err != nil || !paused {
		t.Fatalf("pause was lost: %v, %v", paused, err)
	}
	if job, err := queue.Get(ctx, retrying.ID); err != nil || job.RetryAt == nil || !job.RetryAt.Equal(retryAt) || job.Error != "temporary failure" {
		t.Fatalf("retry was lost: %+v, %v", job, err)
	}
	if _, err := queue.Claim(ctx, retryAt); !errors.Is(err, ErrNotFound) {
		t.Fatalf("paused queue claimed work: %v", err)
	}
	if err := queue.SetPaused(ctx, false); err != nil {
		t.Fatal(err)
	}
	if _, err := queue.ClaimFor(ctx, retryAt.Add(-time.Millisecond), "youtube"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("claimed retry too early: %v", err)
	}
	if job, err := queue.Claim(ctx, retryAt); err != nil || job.ID != interrupted.ID || job.Attempt != 1 {
		t.Fatalf("interrupted job did not resume with same attempt budget: %+v, %v", job, err)
	}
	if job, err := queue.Claim(ctx, retryAt); err != nil || job.ID != retrying.ID || job.Attempt != 2 || job.RetryAt != nil {
		t.Fatalf("scheduled retry did not resume: %+v, %v", job, err)
	}
}

func TestConcurrentEnqueueAndClaimDeduplicatesAcrossSources(t *testing.T) {
	_, queue := openTestQueue(t, filepath.Join(t.TempDir(), "queue.sqlite"))
	ctx := t.Context()
	const workers = 12
	type result struct {
		job Job
		err error
	}
	results := make(chan result, workers)
	var group sync.WaitGroup
	for i := range workers {
		group.Go(func() {
			sourceKey := "source-a"
			if i%2 == 0 {
				sourceKey = "source-b"
			}
			job, err := queue.Enqueue(ctx, Job{Provider: "youtube", SourceKey: sourceKey, ItemID: "shared", MaxAttempts: 3})
			results <- result{job, err}
		})
	}
	group.Wait()
	var first Job
	for range workers {
		got := <-results
		if got.err != nil {
			t.Fatal(got.err)
		}
		if first.ID == 0 {
			first = got.job
		}
		if got.job.ID != first.ID || got.job.SourceKey != first.SourceKey {
			t.Fatalf("duplicated job: %+v and %+v", first, got.job)
		}
	}
	other := enqueueTestJob(t, queue, "other", "shared")
	if other.ID == first.ID {
		t.Fatal("an unrelated provider cannot share the same item ID")
	}
	for range workers {
		group.Go(func() {
			job, err := queue.Claim(ctx, time.Now())
			results <- result{job, err}
		})
	}
	group.Wait()
	claimed := make(map[int64]bool)
	for range workers {
		got := <-results
		job, err := got.job, got.err
		if err != nil && !errors.Is(err, ErrNotFound) {
			t.Fatal(err)
		}
		if job.ID == 0 {
			continue
		}
		if claimed[job.ID] || job.Attempt != 1 {
			t.Fatalf("job was claimed more than once: %+v", job)
		}
		claimed[job.ID] = true
	}
	if !claimed[first.ID] || !claimed[other.ID] || len(claimed) != 2 {
		t.Fatalf("unexpected claimed jobs: %v", claimed)
	}
}

func TestQueueTransitionsAndProviderSideEffectsAreAtomic(t *testing.T) {
	db, queue := openTestQueue(t, filepath.Join(t.TempDir(), "queue.sqlite"))
	ctx := t.Context()
	if _, err := db.Exec("CREATE TABLE fixture_history (job_id INTEGER PRIMARY KEY)"); err != nil {
		t.Fatal(err)
	}
	job := enqueueTestJob(t, queue, "youtube", "video-1")
	jobJSON, err := json.Marshal(job)
	if err != nil || strings.Contains(string(jobJSON), "internal") {
		t.Fatalf("provider payload was exposed: %s %v", jobJSON, err)
	}
	failedHook := errors.New("blocked provider operation")
	mutate := func(tx *sql.Tx, job Job) error {
		_, err := tx.Exec("INSERT INTO fixture_history VALUES (?)", job.ID)
		return err
	}
	if _, err := queue.CancelWith(ctx, job.ID, func(tx *sql.Tx, job Job) error {
		return errors.Join(mutate(tx, job), failedHook)
	}); !errors.Is(err, failedHook) {
		t.Fatalf("cancel did not return provider failure: %v", err)
	}
	claimed, err := queue.Claim(ctx, time.Now())
	if err != nil || claimed.ID != job.ID {
		t.Fatalf("failed cancel removed job: %+v, %v", claimed, err)
	}
	if _, err := queue.Cancel(ctx, job.ID); !errors.Is(err, ErrConflict) {
		t.Fatalf("cancel accepted a running job: %v", err)
	}
	amount := 50.0
	queue.Progress(job.ID, "publish", &amount)
	amount = 32
	if job, err := queue.Get(ctx, job.ID); err != nil || job.Phase != "publish" || job.Progress == nil || *job.Progress != 50 {
		t.Fatalf("live progress did not attach to running job: %+v, %v", job, err)
	}
	if err := queue.FinishWith(context.WithoutCancel(ctx), job.ID, Outcome{Status: Succeeded}, mutate); err != nil {
		t.Fatal(err)
	}
	queued := enqueueTestJob(t, queue, "youtube", "cancelled-fixture")
	if job, err := queue.CancelWith(ctx, queued.ID, mutate); err != nil || job.Status != Cancelled {
		t.Fatalf("cancel did not persist: %+v, %v", job, err)
	}
	if active, err := queue.HasActive(ctx, "youtube", "source-1", ""); err != nil || active {
		t.Fatalf("terminal jobs marked active: %v, %v", active, err)
	}
	if jobs, err := queue.List(ctx, "youtube", "source-1", 10); err != nil || len(jobs) != 2 {
		t.Fatalf("job history was lost: %+v, %v", jobs, err)
	}
}
