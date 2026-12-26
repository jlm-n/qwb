package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	addRecoveryInterval = 3 * time.Second
	addRecoveryRequest  = 10 * time.Second
)

type addRecoveryTask struct {
	id       string
	next     time.Time
	failures int
}

type trackerAddRecovery struct {
	adder  *trackerAdder
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mu    sync.Mutex
	tasks map[string]addRecoveryTask
}

func (search *TrackerSearch) startAddRecovery(adder *trackerAdder, parent context.Context, resumePending bool) {
	ctx, cancel := context.WithCancel(parent)
	recovery := &trackerAddRecovery{
		adder: adder, ctx: ctx, cancel: cancel, done: make(chan struct{}), tasks: make(map[string]addRecoveryTask),
	}
	search.recoveryMu.Lock()
	defer search.recoveryMu.Unlock()
	if previous := search.recovery; previous != nil {
		previous.cancel()
		<-previous.done
	}
	search.recovery, adder.recovery = recovery, recovery
	go recovery.run(resumePending)
}

// Close stops optional background add recovery before the library database is closed.
func (search *TrackerSearch) Close() {
	search.recoveryMu.Lock()
	defer search.recoveryMu.Unlock()
	if recovery := search.recovery; recovery != nil {
		recovery.cancel()
		<-recovery.done
		search.recovery = nil
	}
}

func (adder *trackerAdder) scheduleJob(job storedTrackerJob) {
	if adder.recovery == nil || job.record.NativeOwner == "" {
		return
	}
	if job.outcome().Status != "pending" {
		adder.recovery.remove(job.id)
		return
	}
	adder.recovery.schedule(job.id)
}

func (recovery *trackerAddRecovery) schedule(id string) {
	if recovery.ctx.Err() != nil {
		return
	}
	recovery.mu.Lock()
	defer recovery.mu.Unlock()
	if _, exists := recovery.tasks[id]; !exists {
		recovery.tasks[id] = addRecoveryTask{id: id}
	}
}

func (recovery *trackerAddRecovery) scheduled(id string) bool {
	recovery.mu.Lock()
	defer recovery.mu.Unlock()
	_, exists := recovery.tasks[id]
	return exists
}

func (recovery *trackerAddRecovery) remove(id string) {
	recovery.mu.Lock()
	defer recovery.mu.Unlock()
	delete(recovery.tasks, id)
}

func (recovery *trackerAddRecovery) run(resumePending bool) {
	defer close(recovery.done)
	if resumePending && recovery.ctx.Err() == nil {
		if err := recovery.resume(); err != nil && !errors.Is(err, context.Canceled) {
			slog.Warn("Could not resume stored native torrent adds")
		}
	}
	ticker := time.NewTicker(addRecoveryInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			recovery.poll()
		case <-recovery.ctx.Done():
			return
		}
	}
}

func (recovery *trackerAddRecovery) resume() error {
	rows, err := recovery.adder.search.jobs.db.QueryContext(recovery.ctx, `
		SELECT id FROM torrent_add_requests
		WHERE json_type(record, '$.nativeOwner') = 'text' AND json_extract(record, '$.nativeOwner') != ''
		AND COALESCE(json_extract(record, '$.outcome.status'), 'pending') = 'pending'
		ORDER BY rowid
	`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return err
		}
		if trackerResultID.MatchString(id) {
			recovery.schedule(id)
		}
	}
	return rows.Err()
}

func (recovery *trackerAddRecovery) due() []addRecoveryTask {
	recovery.mu.Lock()
	defer recovery.mu.Unlock()
	due := make([]addRecoveryTask, 0, len(recovery.tasks))
	now := time.Now()
	for _, task := range recovery.tasks {
		if !task.next.After(now) {
			due = append(due, task)
		}
	}
	slices.SortFunc(due, func(first, second addRecoveryTask) int {
		if first.next.Equal(second.next) {
			return strings.Compare(first.id, second.id)
		}
		return first.next.Compare(second.next)
	})
	return due
}

func (recovery *trackerAddRecovery) poll() {
	for _, task := range recovery.due() {
		if recovery.ctx.Err() != nil {
			return
		}
		select {
		case recovery.adder.gate <- struct{}{}:
		default:
			return
		}
		completed, err := recovery.check(task.id)
		<-recovery.adder.gate
		if completed {
			recovery.remove(task.id)
			continue
		}
		delay := addRecoveryInterval
		if err != nil {
			if task.failures == 0 && recovery.ctx.Err() == nil {
				slog.Warn("Native torrent add has not been confirmed", "job", task.id)
			}
			task.failures++
			delay *= time.Duration(min(task.failures+1, 10))
		} else {
			task.failures = 0
		}
		task.next = time.Now().Add(delay)
		recovery.mu.Lock()
		if _, exists := recovery.tasks[task.id]; exists {
			recovery.tasks[task.id] = task
		}
		recovery.mu.Unlock()
	}
}

func (recovery *trackerAddRecovery) check(id string) (bool, error) {
	ctx, cancel := context.WithTimeout(recovery.ctx, addRecoveryRequest)
	defer cancel()
	adder := recovery.adder
	job, err := adder.search.jobs.find(ctx, id)
	if errors.Is(err, sql.ErrNoRows) || err == nil && (job.record.NativeOwner == "" || job.outcome().Status != "pending") {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	switch {
	case job.record.NativeCrossSeed:
		err = adder.checkCrossSeed(ctx, &job, true, false)
	case job.record.NativeManual:
		err = adder.checkManual(ctx, &job, true, false)
	default:
		err = adder.checkNative(ctx, &job, true, false)
	}
	if err != nil && recovery.ctx.Err() == nil && adder.jobAge(job) >= recoveryDeadline(job) {
		err = adder.finishJob(ctx, &job, "needs-review", "Could not verify this add within the recovery window. Check its current qBittorrent status.", "")
	}
	return err == nil && job.outcome().Status != "pending", err
}

func recoveryDeadline(job storedTrackerJob) time.Duration {
	var recheck crossSeedRecheck
	if job.record.NativeCrossSeed && json.Unmarshal(job.record.Recheck, &recheck) == nil && recheck.Phase == "checking" &&
		job.record.StartSent == nil {
		return crossSeedCheckTimeout
	}
	return addSettleTime
}
