//go:build qwb_embed

package qwb

import (
	"embed"
	"io/fs"
)

//go:embed dist
var assets embed.FS

// Frontend returns the Vite build bundled with the executable.
func Frontend() (fs.FS, error) {
	return fs.Sub(assets, "dist")
}
