//go:build !unix

package patreon

import "os/exec"

func configurePatreonProcess(*exec.Cmd) {}
