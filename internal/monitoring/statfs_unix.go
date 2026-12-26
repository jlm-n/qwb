//go:build linux || darwin

package monitoring

import (
	"errors"
	"math"

	"golang.org/x/sys/unix"
)

func mountBytes(path string) (total, used, available int64, err error) {
	var info unix.Statfs_t
	if err := unix.Statfs(path, &info); err != nil {
		return 0, 0, 0, err
	}
	return statBlocks(uint64(info.Bsize), uint64(info.Blocks), uint64(info.Bfree), uint64(info.Bavail))
}

func statBlocks(size, blocks, free, available uint64) (int64, int64, int64, error) {
	if size == 0 || free > blocks || max(blocks, available) > math.MaxInt64/size {
		return 0, 0, 0, errors.New("invalid filesystem capacity")
	}
	return int64(blocks * size), int64((blocks - free) * size), int64(available * size), nil
}
