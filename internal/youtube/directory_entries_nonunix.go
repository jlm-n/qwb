//go:build !unix || aix

package youtube

import "os"

func openDiscoveryDirectory(root *os.Root, name string) (*os.File, error) {
	return root.Open(name)
}
