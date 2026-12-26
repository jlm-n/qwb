//go:build !unix

package library

import "io/fs"

func volumeID(fs.FileInfo) (string, bool) { return "", false }
