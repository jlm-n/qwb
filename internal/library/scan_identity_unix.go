//go:build unix

package library

import (
	"fmt"
	"io/fs"
	"syscall"
)

func volumeID(info fs.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", false
	}
	return fmt.Sprintf("%d:%d", uint64(stat.Dev), stat.Ino), stat.Ino > 0 && stat.Nlink > 1
}
