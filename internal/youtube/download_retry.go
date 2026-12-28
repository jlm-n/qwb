package youtube

import (
	"errors"
	"strings"
	"time"
)

const maxYtDLPAttempts = 3

type ytDLPDownloadError struct {
	message   string
	retryable bool
}

func (failure *ytDLPDownloadError) Error() string { return failure.message }

func ytDLPCanRetry(message string) bool {
	message = strings.ToLower(message)
	for _, permanent := range []string{
		"sign in", "sign-in", "login required", "login is required", "requires authentication",
		"private video", "video is private", "video is unavailable", "video unavailable",
		"video has been removed", "video has been deleted", "not available in your country",
		"members-only", "requested format is not available", "no video formats found",
		"ffmpeg not found", "ffmpeg is not installed", "no space left on device", "permission denied",
		"read-only file system",
	} {
		if strings.Contains(message, permanent) {
			return false
		}
	}
	return true
}

func ytDLPRetryDelay(attempt int) time.Duration {
	if attempt <= 1 {
		return time.Minute
	}
	return 5 * time.Minute
}

func (job DownloadJob) retryAfter(err error, now time.Time) *time.Time {
	var failure *ytDLPDownloadError
	if job.Attempt >= maxYtDLPAttempts || !errors.As(err, &failure) || !failure.retryable {
		return nil
	}
	retryAt := now.UTC().Add(ytDLPRetryDelay(job.Attempt))
	return &retryAt
}
