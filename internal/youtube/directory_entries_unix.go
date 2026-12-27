//go:build unix && !aix

package youtube

import (
	"os"

	"golang.org/x/sys/unix"
)

// openDiscoveryDirectory opens a directory through Root, then duplicates its
// descriptor so ReadDir can use the entry types returned by the filesystem.
// Go 1.27 forces a stat for each entry when reading directly from a Root file.
// For metadata, use Root.Lstat on the relative path. DirEntry.Info can reopen
// the path by name on an ordinary os.File.
func openDiscoveryDirectory(root *os.Root, name string) (*os.File, error) {
	directory, err := root.OpenFile(name, unix.O_DIRECTORY, 0)
	if err != nil {
		return nil, err
	}
	defer directory.Close()
	for {
		fd, err := unix.FcntlInt(directory.Fd(), unix.F_DUPFD_CLOEXEC, 0)
		if err == unix.EINTR {
			continue
		}
		if err != nil {
			return nil, &os.PathError{Op: "dup", Path: directory.Name(), Err: err}
		}
		return os.NewFile(uintptr(fd), directory.Name()), nil
	}
}
