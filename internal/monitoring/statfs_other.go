//go:build !linux && !darwin

package monitoring

import "errors"

func mountBytes(string) (total, used, available int64, err error) {
	return 0, 0, 0, errors.New("filesystem capacity is unavailable on this platform")
}
