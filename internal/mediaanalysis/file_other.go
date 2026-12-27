//go:build !unix

package mediaanalysis

import (
	"errors"
	"io/fs"
	"os"
)

// Identity is unavailable without device and inode support.
func Identity(fs.FileInfo) (string, bool) { return "", false }

func openFile(*os.Root, string) (*os.File, error) {
	return nil, errors.New("local media probes require a Unix-like system")
}
