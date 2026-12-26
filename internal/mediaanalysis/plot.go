package mediaanalysis

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

const maxMetadata = 256 << 20

type Plot struct {
	Name   string `json:"name"`
	Format string `json:"format"`
	PNG    string `json:"png"`
}

func (a *Analyzer) Plot(ctx context.Context, handle *Handle, format string) (Plot, error) {
	if format == "" {
		format = "dv"
	}
	var tool, label, command, suffix string
	switch format {
	case "dv":
		tool, label, command, suffix = "dovi_tool", "Dolby Vision", "extract-rpu", ".bin"
	case "hdr10plus":
		tool, label, command, suffix = "hdr10plus_tool", "HDR10+", "extract", ".json"
	default:
		return Plot{}, Error{http.StatusBadRequest, "Select Dolby Vision or HDR10+ for the plot."}
	}
	select {
	case a.plots <- struct{}{}:
		defer func() { <-a.plots }()
	default:
		return Plot{}, Error{http.StatusTooManyRequests, "An HDR plot is running. Try again when it finishes."}
	}
	for _, binary := range []string{"ffmpeg", tool} {
		if _, err := exec.LookPath(binary); err != nil {
			return Plot{}, Error{http.StatusServiceUnavailable, binary + " is required to generate this plot."}
		}
	}
	directory, err := os.MkdirTemp("", "qwb-hdr-plot-")
	if err != nil {
		return Plot{}, err
	}
	defer os.RemoveAll(directory)
	metadata, output := filepath.Join(directory, "source"+suffix), filepath.Join(directory, "plot.png")
	timed, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	extractCtx, stop := context.WithCancelCause(timed)
	defer stop(nil)

	err = withAlias(handle, func(alias string) error {
		watchDone := make(chan struct{})
		go limitMetadata(extractCtx, metadata, stop, watchDone)
		defer func() {
			stop(nil)
			<-watchDone
		}()
		extractor := localCommand(extractCtx, tool, command, "-o", metadata, "-")
		ffmpeg := localCommand(extractCtx, "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error",
			"-protocol_whitelist", "file,pipe", "-format_whitelist", "matroska,mov,hevc,mpegts",
			"-i", alias, "-map", "0:V:0", "-c:v", "copy", "-bsf:v", "hevc_mp4toannexb", "-f", "hevc", "pipe:1")
		ffmpeg.ExtraFiles = []*os.File{handle.File}
		read, write, err := os.Pipe()
		if err != nil {
			return err
		}
		defer read.Close()
		defer write.Close()
		extractor.Stdin, ffmpeg.Stdout = read, write
		if err = extractor.Start(); err != nil {
			return err
		}
		if err = ffmpeg.Start(); err != nil {
			_ = extractor.Process.Kill()
			_ = extractor.Wait()
			return err
		}
		_ = read.Close()
		_ = write.Close()
		ffmpegError, extractError := ffmpeg.Wait(), extractor.Wait()
		if cause := context.Cause(extractCtx); cause != nil {
			return cause
		}
		if info, err := os.Stat(metadata); err == nil && info.Size() > maxMetadata {
			return metadataTooLarge
		}
		if ffmpegError != nil || extractError != nil {
			message := "No usable " + label + " metadata was found in the selected HEVC video track."
			if format == "hdr10plus" {
				message += " HDR10 uses static metadata and has no per-frame metadata to plot."
			}
			return Error{http.StatusUnprocessableEntity, message}
		}
		return nil
	})
	if err != nil {
		return Plot{}, plotError(timed, err)
	}
	draw := localCommand(timed, tool, "plot", metadata, "-t", label+" brightness metadata", "-o", output)
	if err = draw.Run(); err != nil {
		return Plot{}, plotError(timed, Error{http.StatusUnprocessableEntity, "Could not plot the " + label + " metadata for this video."})
	}
	if err = handle.Verify(); err != nil {
		return Plot{}, err
	}
	image, err := readPNG(output)
	if err != nil {
		return Plot{}, err
	}
	return Plot{Name: handle.file.Name(), Format: format, PNG: base64.StdEncoding.EncodeToString(image)}, nil
}

var metadataTooLarge = Error{http.StatusUnprocessableEntity, "The extracted HDR metadata exceeds the maximum size for a plot."}

func limitMetadata(ctx context.Context, path string, stop context.CancelCauseFunc, done chan<- struct{}) {
	defer close(done)
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if info, err := os.Stat(path); err == nil && info.Size() > maxMetadata {
				stop(metadataTooLarge)
			}
		}
	}
}

func plotError(ctx context.Context, err error) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return Error{http.StatusGatewayTimeout, "Generating this HDR plot timed out."}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return err
}

func readPNG(path string) ([]byte, error) {
	const maxPNG = 4 << 20
	signature := []byte{137, 80, 78, 71, 13, 10, 26, 10}
	file, err := os.Open(path)
	if err != nil {
		return nil, Error{http.StatusUnprocessableEntity, "The HDR tool returned an empty or oversized plot."}
	}
	defer file.Close()
	image, err := io.ReadAll(io.LimitReader(file, maxPNG+1))
	if err != nil || len(image) < len(signature) || len(image) > maxPNG {
		return nil, Error{http.StatusUnprocessableEntity, "The HDR tool returned an empty or oversized plot."}
	}
	if !bytes.HasPrefix(image, signature) {
		return nil, Error{http.StatusUnprocessableEntity, "The HDR tool returned an invalid plot."}
	}
	return image, nil
}
