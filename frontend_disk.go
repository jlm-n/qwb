//go:build !qwb_embed

package qwb

import (
	"io/fs"
	"os"
)

// Frontend serves the Vite build from the working directory during development.
func Frontend() (fs.FS, error) {
	return os.DirFS("dist"), nil
}
