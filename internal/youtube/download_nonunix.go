//go:build !unix

package youtube

import "os/exec"

func configureDownloadProcess(*exec.Cmd) {}
