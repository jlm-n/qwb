//go:build unix

package youtube

import (
	"errors"
	"os"
	"os/exec"
	"syscall"
)

func configureDownloadProcess(cmd *exec.Cmd) {
	// Terminate post-processing children as well as yt-dlp during shutdown.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		err := syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		if errors.Is(err, syscall.ESRCH) {
			return os.ErrProcessDone
		}
		return err
	}
}
