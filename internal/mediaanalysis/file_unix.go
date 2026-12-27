//go:build unix

package mediaanalysis

import (
	"fmt"
	"io/fs"
	"os"
	"syscall"
)

// Identity returns the device and inode of a filesystem object.
func Identity(info fs.FileInfo) (string, bool) {
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok {
		return "", false
	}
	return fmt.Sprintf("%d:%d", uint64(stat.Dev), stat.Ino), true
}

func openFile(root *os.Root, path string) (*os.File, error) {
	return root.OpenFile(path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
}
